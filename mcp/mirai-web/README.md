# Y Combinator MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that gives AI agents structured access to [ycombinator.com](https://www.ycombinator.com) — the Y Combinator website.

Agents can search 5,000+ YC-funded companies, read the startup library, browse the blog, explore YC partners and people, and retrieve program details — all through clean tool calls.

---

## Features

| Tool | Description |
|---|---|
| `search_companies` | Search the YC Startup Directory by name, batch, industry, region, hiring status |
| `get_company_details` | Get full details for a specific company (description, founders, news) |
| `search_library` | Search 400+ YC videos, podcasts and essays by keyword and category |
| `get_library_item` | Read the text / metadata of a specific library article or video |
| `get_library_carousels` | List all curated playlists on the YC Library homepage |
| `get_blog_posts` | Browse YC blog posts; filter by category tag |
| `get_blog_post` | Read the full text of a YC blog post |
| `get_partners` | List all current YC General Partners with bios and profile URLs |
| `get_person_profile` | Get a YC partner or staff profile (bio, stats, unicorns advised) |
| `get_about_info` | Full YC program details: funding terms, batch structure, office hours |
| `get_apply_info` | Current batch info, deadlines, and application portal URL |
| `get_faq` | YC Frequently Asked Questions |
| `get_investor_info` | Resources for investors: Demo Day, fundraising docs, handshake protocol |
| `search_launches` | Browse Launch YC — recent company launches, filterable by industry |
| `get_yc_stats` | Key YC statistics: companies funded, valuation, investment terms, alumni |

---

## Installation

### Prerequisites

- Node.js 18+
- npm or yarn

### Setup

```bash
# Clone or copy this directory
cd ycombinator-mcp-server

# Install dependencies
npm install

# Build TypeScript
npm run build

# Run
npm start
```

For development with auto-reload:

```bash
npm run dev
```

---

## Usage with Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "ycombinator": {
      "command": "node",
      "args": ["/path/to/ycombinator-mcp-server/dist/index.js"]
    }
  }
}
```

Or with `npx` if published:

```json
{
  "mcpServers": {
    "ycombinator": {
      "command": "npx",
      "args": ["ycombinator-mcp-server"]
    }
  }
}
```

---

## Tool Reference

### `search_companies`

Search the YC Startup Directory (5,000+ companies).

**Parameters:**
- `query` (string, optional) — full-text search (name, description)
- `batch` (string, optional) — YC batch code, e.g. `"W09"`, `"S23"`, `"W25"`
- `industry` (string, optional) — e.g. `"B2B"`, `"Consumer"`, `"Fintech"`, `"Healthcare"`
- `region` (string, optional) — e.g. `"San Francisco Bay Area"`, `"India"`, `"Europe"`
- `is_hiring` (boolean, optional) — filter to companies with open roles
- `top_companies` (boolean, optional) — filter to YC's 91 top companies
- `page` (number, optional) — 0-indexed page (default: 0)
- `per_page` (number, optional) — results per page, max 40 (default: 20)

**Example:**
```json
{
  "query": "payments",
  "batch": "S09",
  "is_hiring": true
}
```

---

### `get_company_details`

Get details about a single company.

**Parameters:**
- `slug` (string, required) — company slug from `search_companies`, e.g. `"airbnb"`, `"stripe"`

**Example:**
```json
{ "slug": "openai" }
```

---

### `search_library`

Search the YC Startup Library (400+ resources).

**Parameters:**
- `query` (string, optional) — e.g. `"fundraising"`, `"product market fit"`
- `media_type` (string, optional) — `"blog"` | `"video"` | `"external"`
- `category` (string, optional) — e.g. `"Fundraising + Investors"`, `"Product"`, `"Growth"`, `"Co-Founders"`, `"Founder Psychology"`, `"Becoming a Founder"`, `"Startup Ideas"`, `"Customers"`, `"Management"`, `"Technical"`, `"YC"`, `"Finance"`, `"Design"`, `"Legal"`, `"People"`
- `page` (number, optional) — 0-indexed (default: 0)
- `per_page` (number, optional) — default 20

**Example:**
```json
{
  "query": "how to raise a seed round",
  "media_type": "video"
}
```

---

### `get_library_item`

Read a specific library article or video.

**Parameters:**
- `id_slug` (string, required) — item identifier from `search_library`, e.g. `"4D-yc-s-essential-startup-advice"`

---

### `get_library_carousels`

No parameters. Returns list of all curated playlist names on the Library homepage.

---

### `get_blog_posts`

Browse the YC blog.

**Parameters:**
- `tag` (string, optional) — category slug: `"admissions"`, `"advice"`, `"biotech"`, `"blockchain"`, `"essay"`, `"female-founders"`, `"founder-stories"`, `"interview"`, `"startup-school"`, `"work-at-a-startup"`, `"yc-events"`
- `tab` (string, optional) — `"all"` | `"jobs"` | `"startup-school"` (default: `"all"`)
- `page` (number, optional) — 1-indexed (default: 1)

---

### `get_blog_post`

Read a specific blog post.

**Parameters:**
- `slug` (string, required) — post slug from `get_blog_posts`, e.g. `"welcome-harshita"`, `"2026-demo-days"`

---

### `get_partners`

No parameters. Returns all 16 current YC General Partners with profile URLs.

---

### `get_person_profile`

Get a person's profile page.

**Parameters:**
- `slug` (string, required) — person slug, e.g. `"garry-tan"`, `"harj-taggar"`

---

### `get_about_info` / `get_apply_info` / `get_faq` / `get_investor_info`

No parameters. Return scraped content from the respective pages.

---

### `search_launches`

Browse Launch YC.

**Parameters:**
- `query` (string, optional) — company name search
- `industry` (string, optional) — `"AI"`, `"B2B"`, `"Climate"`, `"Cryptocurrency"`, `"Design"`, `"Devtools"`, `"Education"`, `"Fintech"`, `"Marketplace"`, `"SaaS"`
- `batch` (string, optional) — YC batch code

---

### `get_yc_stats`

No parameters. Returns key YC statistics (companies funded, combined valuation, investment terms, acceptance rate, notable alumni).

---

## Architecture

The server uses:
- **MCP SDK** (`@modelcontextprotocol/sdk`) for the protocol layer and stdio transport
- **Algolia search API** (YC's public read-only API) for fast company and library search
- **HTML scraping** (via `fetch` + regex) as a fallback for pages without an API

The Algolia integration uses YC's own public search keys embedded in their SPA, enabling the same fast, faceted search the YC website uses.

---

## Limitations

- The YC application portal (`apply.ycombinator.com`) is an external site requiring authentication — this server provides information and the URL, but cannot submit applications on a user's behalf.
- The jobs board (`workatastartup.com`) requires authentication — this server provides the sign-up URL.
- Bookmarking library items requires a logged-in YC account — this server cannot perform that action.
- Library video content is embedded YouTube — this server returns metadata and the YC URL, not the video itself.
- HTML scraping may break if YC's page structure changes significantly.

---

## License

MIT
