// qr.swift TEXT OUT.png: a QR code of TEXT, made with the system's own generator.
import AppKit
import CoreImage

let args = CommandLine.arguments
guard args.count == 3, let filter = CIFilter(name: "CIQRCodeGenerator") else {
    FileHandle.standardError.write("usage: qr.swift TEXT OUT.png\n".data(using: .utf8)!)
    exit(2)
}
filter.setValue(args[1].data(using: .utf8), forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
guard let code = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { exit(1) }
// A white margin: scanners need the quiet zone, and terminals are dark.
let framed = code.transformed(by: CGAffineTransform(translationX: 32, y: 32))
    .composited(over: CIImage(color: .white).cropped(to: code.extent.insetBy(dx: -32, dy: -32).offsetBy(dx: 32, dy: 32)))
let bitmap = NSBitmapImageRep(ciImage: framed)
guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: args[2]))
