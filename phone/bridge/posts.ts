export type Post = { id: number; pane: number; tab: string; text: string; at: number; mine?: boolean; reaction?: string; asks?: true; next?: string };

/** The feed: summaries and the messages sent from the phone, oldest dropped past `cap`. */
export class Posts {
  private posts: Post[] = [];
  private nextId = 1;
  constructor(private cap = 500) {}

  static from(saved: string, cap = 500): Posts {
    const posts = new Posts(cap);
    try {
      const data = JSON.parse(saved);
      const valid = (p: any) =>
        Number.isInteger(p?.id) && Number.isInteger(p.pane) && typeof p.tab === 'string' &&
        typeof p.text === 'string' && typeof p.at === 'number';
      if (Array.isArray(data?.posts) && data.posts.every(valid) && Number.isInteger(data.nextId)) {
        posts.posts = data.posts.slice(-cap);
        posts.nextId = data.nextId;
      }
    } catch {
      // A damaged file is an empty feed, not a dead bridge.
    }
    return posts;
  }

  add(post: Omit<Post, 'id'>): Post {
    const saved = { id: this.nextId++, ...post };
    this.posts.push(saved);
    if (this.posts.length > this.cap) this.posts.splice(0, this.posts.length - this.cap);
    return saved;
  }

  /** Sets the owner's reaction on a post; undefined when there is no such post. */
  react(id: number, emoji: string): Post | undefined {
    const post = this.posts.find((p) => p.id === id);
    if (post) post.reaction = emoji;
    return post;
  }

  get(id: number): Post | undefined {
    return this.posts.find((p) => p.id === id);
  }

  /** Newest first. */
  list(filter: { pane?: number; after?: number } = {}): Post[] {
    return this.posts
      .filter((p) => (filter.pane === undefined || p.pane === filter.pane) && p.id > (filter.after ?? 0))
      .reverse();
  }

  dump(): string {
    return JSON.stringify({ nextId: this.nextId, posts: this.posts });
  }
}
