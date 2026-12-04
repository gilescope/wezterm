import XCTest
@testable import TabfeedCore

final class PairingTests: XCTestCase {
    let pin = String(repeating: "ab", count: 32)

    func testAScannedLinkBecomesAPairing() throws {
        let pairing = try XCTUnwrap(Pairing(link: "tabfeed://pair?host=mac.local&port=8443&token=t-_1&pin=\(pin)"))
        XCTAssertEqual(pairing, Pairing(host: "mac.local", port: 8443, token: "t-_1", pin: pin))
        XCTAssertEqual(pairing.url(path: "/v1/tabs")?.absoluteString, "https://mac.local:8443/v1/tabs")
    }

    func testSurroundingSpaceFromAPasteIsIgnored() {
        XCTAssertNotNil(Pairing(link: "  tabfeed://pair?host=h&port=1&token=t&pin=\(pin)\n"))
    }

    func testAnythingElseIsRefused() {
        for link in [
            "", "https://pair?host=h&port=1&token=t&pin=\(pin)", "tabfeed://pair?host=h&port=1&token=t",
            "tabfeed://pair?host=h&port=0&token=t&pin=\(pin)", "tabfeed://pair?host=h&port=70000&token=t&pin=\(pin)",
            "tabfeed://pair?host=&port=1&token=t&pin=\(pin)", "tabfeed://pair?host=h&port=1&token=&pin=\(pin)",
            "tabfeed://pair?host=h&port=1&token=t&pin=abc", "tabfeed://pair?host=h/x&port=1&token=t&pin=\(pin)",
        ] {
            XCTAssertNil(Pairing(link: link), link)
        }
    }

    func testQueryItemsAreEscaped() {
        let pairing = Pairing(host: "h", port: 1, token: "t", pin: pin)
        XCTAssertEqual(pairing.url(path: "/v1/posts", query: ["after": "7", "pane": "3"])?.absoluteString,
                       "https://h:1/v1/posts?after=7&pane=3")
    }
}

final class PinTests: XCTestCase {
    func testOnlyTheCertificateWithTheScannedFingerprintPasses() {
        let certificate = Data("certificate bytes".utf8)
        let pin = Pin.fingerprint(of: certificate)
        XCTAssertEqual(pin.count, 64)
        XCTAssertTrue(Pin.matches(certificate: certificate, pin: pin))
        XCTAssertTrue(Pin.matches(certificate: certificate, pin: pin.uppercased()))
        XCTAssertFalse(Pin.matches(certificate: Data("another".utf8), pin: pin))
        XCTAssertFalse(Pin.matches(certificate: certificate, pin: ""))
    }
}

final class ModelTests: XCTestCase {
    func testTheBridgeRepliesDecode() throws {
        let tabs = try JSONDecoder().decode(TabList.self, from: Data("""
        {"tabs":[{"pane":3,"name":"gadget","cwd":"/g","claude":true,"watched":true,
                  "latest":{"id":1,"pane":3,"tab":"gadget","text":"built","at":1796115375201}},
                 {"pane":4,"name":"idle","cwd":"/i","claude":false,"watched":false}]}
        """.utf8))
        XCTAssertEqual(tabs.tabs.map(\.name), ["gadget", "idle"])
        XCTAssertEqual(tabs.tabs[0].latest?.text, "built")
        XCTAssertNil(tabs.tabs[1].latest)
        XCTAssertEqual(tabs.tabs.map(\.watched), [true, false])
        let watch = try JSONDecoder().decode(Watching.self, from: Data(#"{"pane":3,"watched":true}"#.utf8))
        XCTAssertTrue(watch.watched)

        let posts = try JSONDecoder().decode(PostList.self, from: Data("""
        {"posts":[{"id":2,"pane":3,"tab":"gadget","text":"hi","at":1000,"mine":true},
                  {"id":1,"pane":3,"tab":"gadget","text":"built","at":0,"reaction":"👍"}]}
        """.utf8))
        XCTAssertEqual(posts.posts.map(\.isMine), [true, false])
        XCTAssertEqual(posts.posts.map(\.reaction), [nil, "👍"])
        XCTAssertEqual(Post.reactions, ["👍", "👎", "❤️"])
        XCTAssertEqual(posts.posts[0].date, Date(timeIntervalSince1970: 1))
    }

    func testATabWaitsOnMeWhileItsNewestPostAsks() throws {
        let posts = try JSONDecoder().decode(PostList.self, from: Data("""
        {"posts":[{"id":6,"pane":5,"tab":"c","text":"which?","at":0,"asks":true},
                  {"id":5,"pane":4,"tab":"b","text":"ok","at":0,"mine":true},
                  {"id":4,"pane":4,"tab":"b","text":"approve?","at":0,"asks":true},
                  {"id":3,"pane":3,"tab":"a","text":"email?","at":0,"asks":true},
                  {"id":2,"pane":3,"tab":"a","text":"built","at":0},
                  {"id":1,"pane":5,"tab":"c","text":"old?","at":0,"asks":true}]}
        """.utf8)).posts
        XCTAssertEqual(posts.map(\.isAsk), [true, false, true, true, false, true])
        // Pane 4 was answered from the phone; pane 5 shows only its newest question.
        XCTAssertEqual(Post.waiting(posts).map(\.id), [6, 3])
        XCTAssertEqual(Post.waiting([]), [])
    }

    func testNewPostsMergeNewestFirstWithoutDuplicates() {
        func post(_ id: Int) -> Post { Post(id: id, pane: 1, tab: "t", text: "\(id)", at: 0, mine: nil) }
        let merged = Post.merge([post(3), post(1)], with: [post(4), post(3), post(2)])
        XCTAssertEqual(merged.map(\.id), [4, 3, 2, 1])
    }

    func testALineSaidAloudIsMarkedWithItsLevel() throws {
        let json = #"{"posts":[{"id":2,"pane":3,"tab":"a","text":"Tests pass.","at":0,"level":"warn"},{"id":1,"pane":3,"tab":"a","text":"news","at":0}]}"#
        let posts = try JSONDecoder().decode(PostList.self, from: Data(json.utf8)).posts
        XCTAssertEqual(posts.map(\.said), [.warn, nil])
    }

    func testAgeReadsShort() {
        let now = Date(timeIntervalSince1970: 100_000)
        func age(_ seconds: Double) -> String { Post.age(of: now.addingTimeInterval(-seconds), now: now) }
        XCTAssertEqual(age(5), "now")
        XCTAssertEqual(age(90), "1m")
        XCTAssertEqual(age(3 * 3600 + 10), "3h")
        XCTAssertEqual(age(2 * 86400 + 5), "2d")
    }

    func testAScreenDecodesAndKnowsItsWidestLine() throws {
        let screen = try JSONDecoder().decode(Screen.self, from: Data("""
        {"pane":3,"text":"$ ls\\nCargo.toml  src  ünïcode-wide\\nok","at":1000}
        """.utf8))
        XCTAssertEqual(screen.pane, 3)
        XCTAssertEqual(screen.columns, 29)
        XCTAssertEqual(Screen(pane: 1, text: "", at: 0).columns, 0)
    }

    func testTheFontFitsTheWidestLineWithinReadableBounds() {
        // A monospaced glyph is ~0.6 of its point size wide.
        XCTAssertEqual(Screen.fittingFontSize(width: 720, columns: 120), 10, accuracy: 0.01)
        XCTAssertEqual(Screen.fittingFontSize(width: 720, columns: 400), 6)   // never unreadably small: scroll instead
        XCTAssertEqual(Screen.fittingFontSize(width: 720, columns: 10), 16)   // never a poster
        XCTAssertEqual(Screen.fittingFontSize(width: 720, columns: 0), 16)
    }

    func testATabKnowsItsOrgWhenItIsInOne() throws {
        let tabs = try JSONDecoder().decode(TabList.self, from: Data("""
        {"tabs":[{"pane":1,"name":"earthbuild","cwd":"/g/EarthBuild/earthbuild","claude":true,"watched":false,"org":"EarthBuild"},
                 {"pane":2,"name":"me","cwd":"/Users/me","claude":false,"watched":false}]}
        """.utf8)).tabs
        XCTAssertEqual(tabs.map(\.org), ["EarthBuild", nil])
    }

    func testAPullRequestDecodesWithItsVerdictAndTab() throws {
        let prs = try JSONDecoder().decode(PrList.self, from: Data("""
        {"prs":[{"repo":"acme/w","number":7,"title":"t","url":"https://github.com/acme/w/pull/7","draft":false,"checks":"fail",
                 "review":"APPROVED","updated":5,"branch":"b","mine":true,"verdict":"land","pane":3},
                {"repo":"acme/w","number":8,"title":"u","url":"https://github.com/acme/w/pull/8","draft":true,"checks":"none",
                 "review":"","updated":4,"branch":"c","mine":false}]}
        """.utf8)).prs
        XCTAssertEqual(prs.map(\.verdict), [.land, nil])
        XCTAssertEqual(prs.map(\.pane), [3, nil])
        XCTAssertEqual(prs[0].label, "w 7")
        XCTAssertEqual(prs[0].id, "https://github.com/acme/w/pull/7")
    }

    func testTerminalSymbolsAreDrawnAsTextNotEmoji() {
        let vs15 = "\u{FE0E}"
        // Claude Code's step bullet, a pause sign and a warning: text, as the terminal draws them.
        XCTAssertEqual(Screen.asText("\u{23FA} Bash"), "\u{23FA}\(vs15) Bash")
        XCTAssertEqual(Screen.asText("\u{23F8} \u{26A0} x"), "\u{23F8}\(vs15) \u{26A0}\(vs15) x")
        // Already chosen either way: left alone. Digits, #, * and real emoji are untouched.
        XCTAssertEqual(Screen.asText("\u{26A0}\u{FE0F} \u{26A0}\(vs15)"), "\u{26A0}\u{FE0F} \u{26A0}\(vs15)")
        XCTAssertEqual(Screen.asText("# 1 * 😀 ✻ ⎿ plain"), "# 1 * 😀 ✻ ⎿ plain")
    }

    func testAPullRequestInFullDecodes() throws {
        let detail = try JSONDecoder().decode(PrDetail.self, from: Data("""
        {"pr":{"repo":"acme/w","number":7,"title":"t","url":"u","draft":false,"checks":"pass","review":"","updated":5,"branch":"b","mine":false},
         "base":"main","labels":["bug"],"author":"ann","body":"## What",
         "events":[{"kind":"note","who":"rev","at":1000,"text":"off by one","path":"src/a.rs","line":7},
                   {"kind":"review","who":"rev","at":2000,"text":"","state":"APPROVED"}]}
        """.utf8))
        XCTAssertEqual(detail.pr.number, 7)
        XCTAssertEqual(detail.events.map(\.kind), [.note, .review])
        XCTAssertEqual(detail.events[0].place, "src/a.rs:7")
        XCTAssertEqual(detail.events[1].verdict, "approved")
        XCTAssertNil(detail.events[0].verdict)
    }

    func testAPullRequestDescriptionSplitsIntoBlocks() {
        let text = """
        <!-- the template's hint,
        over two lines -->
        ## What

        Fixes the **thing**.
        Second line.

        - [x] done
          - nested
        * [ ] not yet
        > quoted
        ```rust
        let x = 1;

        ```
        | a | b |
        | - | - |
        """
        XCTAssertEqual(Markdown.blocks(text), [
            .heading(2, "What"),
            .text("Fixes the **thing**.\nSecond line."),
            .bullet("done", depth: 0, ticked: true),
            .bullet("nested", depth: 1, ticked: nil),
            .bullet("not yet", depth: 0, ticked: false),
            .quote("quoted"),
            .code("let x = 1;\n"),
            .code("| a | b |\n| - | - |"),
        ])
        XCTAssertEqual(Markdown.blocks("```\nnever closed"), [.code("never closed")])
        XCTAssertEqual(Markdown.blocks(""), [])
    }

    func testAPullRequestLinkIsKnownWhereverItPoints() {
        let pr = { (text: String) in Links.pullRequest(URL(string: text)!) }
        XCTAssertEqual(pr("https://github.com/acme/w/pull/12"), "https://github.com/acme/w/pull/12")
        XCTAssertEqual(pr("https://github.com/acme/w/pull/12/files#diff-1"), "https://github.com/acme/w/pull/12")
        XCTAssertEqual(pr("https://github.com/acme/w/pull/12#issuecomment-9"), "https://github.com/acme/w/pull/12")
        XCTAssertNil(pr("https://github.com/acme/w/issues/12"))
        XCTAssertNil(pr("https://evil.example/acme/w/pull/12"))
        XCTAssertNil(pr("http://github.com/acme/w/pull/12"))
    }

    func testBareAddressesInTextAreFoundWithoutTheirPunctuation() {
        let text = "see https://x.io/a?b=1, and (https://github.com/a/b/pull/2). Not main.ts or www.x.io"
        XCTAssertEqual(Links.find(in: text).map { $0.1.absoluteString }, ["https://x.io/a?b=1", "https://github.com/a/b/pull/2"])
        XCTAssertEqual(Links.find(in: text).map { String(text[$0.0]) }, ["https://x.io/a?b=1", "https://github.com/a/b/pull/2"])
    }

    func testMarkdownLinksAreKeptAndBareOnesAdded() throws {
        let text = try AttributedString(markdown: "[the PR](https://a.io/1) then https://b.io/2",
                                        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        let links = Links.linked(text).runs.compactMap(\.link).map(\.absoluteString)
        XCTAssertEqual(links, ["https://a.io/1", "https://b.io/2"])
    }
}
