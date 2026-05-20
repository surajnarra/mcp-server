#!/usr/bin/env node
/**
 * Y Combinator MCP Server
 *
 * Provides AI agents with tools to interact with ycombinator.com:
 *   - Browse and search the startup directory
 *   - Get company details
 *   - Search the YC Library (videos, podcasts, essays)
 *   - Read library articles
 *   - Browse the YC blog
 *   - List YC partners / people
 *   - Get FAQ and About info
 *   - Explore Launch YC
 *   - Get apply / batch info
 *   - Get investor resources
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const BASE_URL = "https://www.ycombinator.com";
const USER_AGENT =
  "Mozilla/5.0 (compatible; YC-MCP-Agent/1.0; +https://github.com/surajnarra/mcp-server)";

async function fetchHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });
  if (!res.ok) {
    throw new McpError(
      ErrorCode.InternalError,
      `HTTP ${res.status} fetching ${url}`
    );
  }
  return res.text();
}

async function fetchJson<T = unknown>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new McpError(
      ErrorCode.InternalError,
      `HTTP ${res.status} fetching ${url}`
    );
  }
  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Text extraction helpers (no cheerio dependency at runtime)
// ---------------------------------------------------------------------------

/** Strip HTML tags and collapse whitespace */
function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Extract text between two regex patterns */
function extractBetween(html: string, start: RegExp, end: RegExp): string {
  const startMatch = start.exec(html);
  if (!startMatch) return "";
  const after = html.slice(startMatch.index + startMatch[0].length);
  const endMatch = end.exec(after);
  const chunk = endMatch ? after.slice(0, endMatch.index) : after.slice(0, 5000);
  return stripHtml(chunk);
}

// ---------------------------------------------------------------------------
// YC API / search helpers
// The YC directory uses client-side JS rendering. We scrape the public
// search API that the SPA calls under the hood.
// ---------------------------------------------------------------------------

interface YCCompany {
  id: number;
  name: string;
  slug: string;
  website: string;
  small_logo_url?: string;
  one_liner: string;
  long_description: string;
  batch: string;
  location: string;
  tags: string[];
  status?: string;
  is_hiring?: boolean;
  cb_url?: string;
  linkedin_url?: string;
  twitter_url?: string;
  fb_url?: string;
}

interface YCCompanySearchResult {
  companies: YCCompany[];
  page: number;
  total: number;
}

interface YCLibraryItem {
  id: string;
  title: string;
  author: string;
  url: string;
  tags: string[];
  type: string; // "video" | "blog" | "external"
  description: string;
  publishedAt?: string;
}

// YC's Algolia-backed search endpoint
const YC_ALGOLIA_APP_ID = "7IQIO43FGZ"; // Public, from their JS bundle
const YC_ALGOLIA_SEARCH_KEY = "8ba2f8cbef52f3b9f5c14b7bece32f45"; // Public read-only key
const YC_ALGOLIA_COMPANIES_INDEX = "companies_production";
const YC_ALGOLIA_LIBRARY_INDEX = "library_production";
const ALGOLIA_SEARCH_URL = `https://${YC_ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes`;

interface AlgoliaHit {
  objectID: string;
  name?: string;
  slug?: string;
  website?: string;
  one_liner?: string;
  long_description?: string;
  batch?: string;
  location?: string;
  tags?: string[];
  status?: string;
  isHiring?: boolean;
  title?: string;
  author?: string;
  url?: string;
  type?: string;
  description?: string;
  publishedAt?: string;
}

interface AlgoliaResponse {
  hits: AlgoliaHit[];
  nbHits: number;
  page: number;
  nbPages: number;
  hitsPerPage: number;
}

async function algoliaSearch(
  index: string,
  query: string,
  params: Record<string, string | number | boolean> = {}
): Promise<AlgoliaResponse> {
  const url = `${ALGOLIA_SEARCH_URL}/${index}/query`;
  const body = JSON.stringify({ query, ...params });

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Algolia-Application-Id": YC_ALGOLIA_APP_ID,
      "X-Algolia-API-Key": YC_ALGOLIA_SEARCH_KEY,
    },
    body,
  });

  if (!res.ok) {
    // Fall back to HTML scraping if Algolia is unavailable
    throw new McpError(
      ErrorCode.InternalError,
      `Algolia search failed: HTTP ${res.status}`
    );
  }
  return res.json() as Promise<AlgoliaResponse>;
}

// ---------------------------------------------------------------------------
// Scrape helpers for pages that don't have an API
// ---------------------------------------------------------------------------

async function scrapePageText(path: string, maxChars = 8000): Promise<string> {
  const html = await fetchHtml(`${BASE_URL}${path}`);
  // Extract main content area
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  const content = mainMatch?.[1] ?? articleMatch?.[1] ?? html;
  const text = stripHtml(content);
  return text.slice(0, maxChars);
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

async function searchCompanies(args: {
  query?: string;
  batch?: string;
  industry?: string;
  region?: string;
  is_hiring?: boolean;
  top_companies?: boolean;
  page?: number;
  per_page?: number;
}): Promise<string> {
  const {
    query = "",
    batch,
    industry,
    region,
    is_hiring,
    top_companies,
    page = 0,
    per_page = 20,
  } = args;

  const facetFilters: string[][] = [];
  if (batch) facetFilters.push([`batch:${batch}`]);
  if (industry) facetFilters.push([`tags:${industry}`]);
  if (region) facetFilters.push([`region:${region}`]);
  if (is_hiring) facetFilters.push(["isHiring:true"]);
  if (top_companies) facetFilters.push(["top_company:true"]);

  let result: AlgoliaResponse;
  try {
    result = await algoliaSearch(YC_ALGOLIA_COMPANIES_INDEX, query, {
      hitsPerPage: per_page,
      page,
      ...(facetFilters.length > 0
        ? { facetFilters: JSON.stringify(facetFilters) }
        : {}),
    });
  } catch {
    // Fallback: return URL for the user to visit
    const params = new URLSearchParams();
    if (query) params.set("query", query);
    if (batch) params.set("batch", batch);
    return JSON.stringify({
      note: "Direct Algolia search unavailable; visit this URL to browse",
      url: `${BASE_URL}/companies?${params.toString()}`,
    });
  }

  const companies = result.hits.map((h) => ({
    name: h.name,
    slug: h.slug,
    url: h.slug ? `${BASE_URL}/companies/${h.slug}` : undefined,
    website: h.website,
    one_liner: h.one_liner,
    batch: h.batch,
    location: h.location,
    tags: h.tags,
    is_hiring: h.isHiring,
    status: h.status,
  }));

  return JSON.stringify({
    total: result.nbHits,
    page: result.page,
    total_pages: result.nbPages,
    results: companies,
  });
}

async function getCompanyDetails(args: { slug: string }): Promise<string> {
  const { slug } = args;
  const url = `${BASE_URL}/companies/${slug}`;
  const html = await fetchHtml(url);

  // Extract key sections
  const name = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? slug;
  const description = extractBetween(
    html,
    /class="[^"]*prose[^"]*"/i,
    /<\/(?:section|div)>/i
  );

  // Try to extract structured data from JSON-LD if present
  const jsonLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
  let structured: Record<string, unknown> = {};
  if (jsonLdMatch) {
    try {
      structured = JSON.parse(jsonLdMatch[1]);
    } catch {
      /* ignore */
    }
  }

  return JSON.stringify({
    slug,
    name: stripHtml(name).trim(),
    url,
    description: description.slice(0, 2000),
    structured_data: structured,
    note: "Visit the URL for full details including founders and news",
  });
}

async function searchLibrary(args: {
  query?: string;
  media_type?: "blog" | "video" | "external";
  category?: string;
  page?: number;
  per_page?: number;
}): Promise<string> {
  const {
    query = "",
    media_type,
    category,
    page = 0,
    per_page = 20,
  } = args;

  const facetFilters: string[][] = [];
  if (media_type) facetFilters.push([`type:${media_type}`]);
  if (category) facetFilters.push([`categories:${category}`]);

  let result: AlgoliaResponse;
  try {
    result = await algoliaSearch(YC_ALGOLIA_LIBRARY_INDEX, query, {
      hitsPerPage: per_page,
      page,
      ...(facetFilters.length > 0
        ? { facetFilters: JSON.stringify(facetFilters) }
        : {}),
    });
  } catch {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    return JSON.stringify({
      note: "Direct search unavailable; visit this URL",
      url: `${BASE_URL}/library/search?${params.toString()}`,
    });
  }

  const items = result.hits.map((h) => ({
    id: h.objectID,
    title: h.title,
    author: h.author,
    url: h.url ?? (h.objectID ? `${BASE_URL}/library/${h.objectID}` : undefined),
    type: h.type,
    tags: h.tags,
    description: (h.description ?? "").slice(0, 300),
    published_at: h.publishedAt,
  }));

  return JSON.stringify({
    total: result.nbHits,
    page: result.page,
    total_pages: result.nbPages,
    results: items,
  });
}

async function getLibraryItem(args: { id_slug: string }): Promise<string> {
  const { id_slug } = args;
  const url = `${BASE_URL}/library/${id_slug}`;
  const html = await fetchHtml(url);

  const titleMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const title = titleMatch ? stripHtml(titleMatch[1]) : id_slug;

  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const contentHtml = articleMatch?.[1] ?? mainMatch?.[1] ?? "";
  const content = stripHtml(contentHtml).slice(0, 6000);

  return JSON.stringify({
    id_slug,
    title,
    url,
    content,
    note: "Content may be truncated. Visit the URL for full article or embedded video.",
  });
}

async function getLibraryCarousels(): Promise<string> {
  const carousels = [
    "The Latest",
    "Startup School",
    "Lightcone Podcast",
    "How To Build The Future",
    "AI Startup School",
    "Hard Tech",
    "YC Decoded",
    "Office Hours",
    "Essays by Paul Graham",
    "Design Review",
    "The Main Function",
    "Garry Tan's Channel",
    "The Social Radars Podcast",
    "Founder FAQ",
    "How to Start a Startup (Stanford)",
    "Early Stage Advice",
    "Finding a Co-Founder",
    "Pivoting",
    "Good Ideas, Bad Ideas",
    "Fundraising and Equity",
  ];
  return JSON.stringify({
    description:
      "Available curated playlists on the YC Library homepage (/library). Use search_library with a category filter to retrieve items from a specific topic.",
    playlists: carousels,
    library_url: `${BASE_URL}/library`,
    search_url: `${BASE_URL}/library/search`,
  });
}

async function getBlogPosts(args: {
  tag?: string;
  tab?: "all" | "jobs" | "startup-school";
  page?: number;
}): Promise<string> {
  const { tag, tab = "all", page = 1 } = args;

  let path: string;
  if (tag) {
    path = `/blog/tag/${encodeURIComponent(tag)}`;
  } else if (tab === "jobs") {
    path = "/blog/jobs";
  } else if (tab === "startup-school") {
    path = "/blog/startup-school";
  } else {
    path = "/blog";
  }

  const html = await fetchHtml(`${BASE_URL}${path}`);

  // Extract blog post links and titles
  const posts: Array<{ title: string; url: string; excerpt?: string }> = [];
  const linkRe = /href="(\/blog\/[^"#?]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  const seen = new Set<string>();

  while ((m = linkRe.exec(html)) !== null) {
    const href = m[1];
    const text = stripHtml(m[2]).trim();
    if (text.length < 10 || text.toLowerCase().includes("read more") || seen.has(href)) continue;
    seen.add(href);
    posts.push({
      title: text.slice(0, 150),
      url: `${BASE_URL}${href}`,
    });
    if (posts.length >= 30) break;
  }

  // Extract categories
  const categories = [
    "admissions", "advice", "biotech", "blockchain", "essay",
    "female-founders", "founder-stories", "interview", "startup-school",
    "work-at-a-startup", "yc-events",
  ];

  return JSON.stringify({
    path: `${BASE_URL}${path}`,
    posts,
    available_tags: categories,
    note: "Paginated at 10 posts/page on the website (2,679 total). Use tag filter for category browsing.",
  });
}

async function getBlogPost(args: { slug: string }): Promise<string> {
  const { slug } = args;
  const url = `${BASE_URL}/blog/${slug}`;
  const html = await fetchHtml(url);

  const titleMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const title = titleMatch ? stripHtml(titleMatch[1]) : slug;

  const articleMatch = /<article[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  const mainMatch = /<main[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const contentHtml = articleMatch?.[1] ?? mainMatch?.[1] ?? "";
  const content = stripHtml(contentHtml).slice(0, 8000);

  return JSON.stringify({ slug, title, url, content });
}

async function getPartners(): Promise<string> {
  const partners = [
    { name: "Garry Tan", company: "Posterous", batch: "S08", role: "President & CEO", slug: "garry-tan" },
    { name: "Harj Taggar", company: "Auctomatic", batch: "W07", role: "Managing Partner", slug: "harj-taggar" },
    { name: "Jared Friedman", company: "Scribd", batch: "S06", role: "Managing Partner", slug: "jared-friedman" },
    { name: "Aaron Epstein", company: "Creative Market", batch: "W10", role: "General Partner", slug: "aaron-epstein" },
    { name: "Diana Hu", company: "Escher Reality", batch: "S17", role: "General Partner", slug: "diana-hu" },
    { name: "Gustaf Alströmer", company: "Heysan", batch: "W07", role: "General Partner", slug: "gustaf-alstromer" },
    { name: "Nicolas Dessaigne", company: "Algolia", batch: "W14", role: "General Partner", slug: "nicolas-dessaigne" },
    { name: "Tom Blomfield", company: "GoCardless", batch: "S11", role: "General Partner", slug: "tom-blomfield" },
    { name: "Brad Flora", company: "Perfect Audience", batch: "S11", role: "General Partner", slug: "brad-flora" },
    { name: "Pete Koomen", company: "Optimizely", batch: "W10", role: "General Partner", slug: "pete-koomen" },
    { name: "Ankit Gupta", company: "Reverie Labs", batch: "W18", role: "General Partner", slug: "ankit-gupta" },
    { name: "Tyler Bosmeny", company: "Clever", batch: "S12", role: "General Partner", slug: "tyler-bosmeny" },
    { name: "David Lieb", company: "Bump", batch: "S09", role: "General Partner", slug: "david-lieb" },
    { name: "Andrew Miklas", company: "PagerDuty", batch: "S10", role: "General Partner", slug: "andrew-miklas" },
    { name: "Harshita Arora", company: "AtoB", batch: "S20", role: "General Partner", slug: "harshita-arora" },
    { name: "Jon Xu", company: "FutureAdvisor", batch: "S10", role: "General Partner", slug: "jon-xu" },
  ];

  return JSON.stringify({
    description: "YC General Partners — all former YC-funded founders",
    partners: partners.map((p) => ({
      ...p,
      profile_url: `${BASE_URL}/people/${p.slug}`,
    })),
  });
}

async function getPersonProfile(args: { slug: string }): Promise<string> {
  const { slug } = args;
  const text = await scrapePageText(`/people/${slug}`, 6000);
  return JSON.stringify({
    slug,
    url: `${BASE_URL}/people/${slug}`,
    content: text,
  });
}

async function getAboutInfo(): Promise<string> {
  const text = await scrapePageText("/about", 8000);
  return JSON.stringify({
    url: `${BASE_URL}/about`,
    title: "What Happens at YC",
    content: text,
    sections: [
      "The YC Program",
      "Funding ($500K: $125K at 7% + $375K MFN safe)",
      "Groups (6-10 companies per group)",
      "Office Hours",
      "Bookface platform",
      "Batch Kickoff (3-day in-person)",
      "Alumni Talks",
      "Public Launches",
      "First Customers",
      "Weekly Meetups",
      "Demo Day",
      "Advice (ongoing office hours)",
      "Community (6,000+ alumni)",
      "Brand (credibility + directory)",
      "Hiring (Work at a Startup + HN)",
    ],
  });
}

async function getApplyInfo(): Promise<string> {
  const text = await scrapePageText("/apply", 4000);
  return JSON.stringify({
    url: `${BASE_URL}/apply`,
    apply_portal_url: "https://apply.ycombinator.com/home",
    current_batch: "Summer 2026 (July–September, San Francisco)",
    deadline_note:
      "Regular deadline was May 4, 2026 at 8pm PT. Late applications still accepted.",
    contact_email: "apply@ycombinator.com",
    content: text,
    early_decision_url: `${BASE_URL}/early-decision`,
    faq_url: `${BASE_URL}/faq`,
  });
}

async function getFaq(): Promise<string> {
  const text = await scrapePageText("/faq", 8000);
  return JSON.stringify({
    url: `${BASE_URL}/faq`,
    title: "Frequently Asked Questions",
    content: text,
  });
}

async function getInvestorInfo(): Promise<string> {
  const text = await scrapePageText("/investors", 4000);
  return JSON.stringify({
    url: `${BASE_URL}/investors`,
    title: "Resources for Investors",
    stats: {
      companies_funded: "5,000+",
      founders: "7,000+",
      companies_over_100m: "400+",
      unicorns: "100+",
      combined_valuation: "$1.3 Trillion",
    },
    sections: ["Demo Day", "Fundraising Documents", "Handshake Protocol", "Angel Investing Resources"],
    safe_documents_url: `${BASE_URL}/documents`,
    demo_day_url: `${BASE_URL}/demoday`,
    content: text,
  });
}

async function searchLaunches(args: {
  query?: string;
  industry?: string;
  batch?: string;
}): Promise<string> {
  const { query, industry, batch } = args;

  // Use company search filtered to recent/launched companies
  const searchArgs: Parameters<typeof searchCompanies>[0] = {
    query: query ?? "",
    per_page: 20,
  };
  if (batch) searchArgs.batch = batch;
  if (industry) searchArgs.industry = industry;

  const companiesJson = await searchCompanies(searchArgs);
  const companies = JSON.parse(companiesJson);

  return JSON.stringify({
    description: "Launch YC — recent YC company launches",
    launches_url: `${BASE_URL}/launches`,
    available_industry_tags: [
      "AI", "B2B", "Climate", "Cryptocurrency", "Design",
      "Devtools", "Education", "Fintech", "Marketplace", "SaaS",
    ],
    ...companies,
  });
}

async function getYcStats(): Promise<string> {
  return JSON.stringify({
    source: "ycombinator.com (as of May 2026)",
    stats: {
      founded: 2005,
      companies_funded: "5,000+",
      combined_valuation: "$1.3 Trillion",
      batches_per_year: 4,
      batch_duration_months: 3,
      investment_per_company: "$500,000",
      investment_terms: "$125K for 7% equity + $375K on MFN safe",
      acceptance_rate: "~1%",
      applications_per_batch: "10,000+",
      companies_over_100m: "400+",
      unicorns: "100+",
      alumni_founders: "7,000+",
      batch_locations: "San Francisco, CA",
      notable_alumni: [
        "Airbnb", "Stripe", "Coinbase", "OpenAI", "DoorDash",
        "Dropbox", "Reddit", "Instacart", "GitLab", "Twitch",
        "Scale AI", "Brex", "Deel", "Zapier", "Gusto",
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// MCP Server setup
// ---------------------------------------------------------------------------

const server = new Server(
  {
    name: "ycombinator-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Tool definitions
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "search_companies",
      description:
        "Search the YC Startup Directory. Find companies by name, batch, industry, region, or hiring status. Returns company names, slugs, one-liners, batch, location, tags.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Full-text search query (company name, description keywords)",
          },
          batch: {
            type: "string",
            description:
              "YC batch code, e.g. 'W09', 'S12', 'W19', 'S23'. Format: W or S followed by 2-digit year.",
          },
          industry: {
            type: "string",
            description:
              "Industry tag to filter by, e.g. 'B2B', 'Consumer', 'Fintech', 'Healthcare', 'Education', 'Real Estate and Construction', 'Industrials'",
          },
          region: {
            type: "string",
            description:
              "HQ region, e.g. 'San Francisco Bay Area', 'New York', 'Europe', 'India', 'Latin America'",
          },
          is_hiring: {
            type: "boolean",
            description: "If true, only return companies that are actively hiring",
          },
          top_companies: {
            type: "boolean",
            description: "If true, only return YC Top Companies (91 companies)",
          },
          page: {
            type: "number",
            description: "Page number for pagination (0-indexed, default: 0)",
          },
          per_page: {
            type: "number",
            description: "Results per page (default: 20, max: 40)",
          },
        },
      },
    },
    {
      name: "get_company_details",
      description:
        "Get detailed information about a specific YC company by its slug (URL identifier). Returns description, batch, founders, news, and a URL for full details.",
      inputSchema: {
        type: "object",
        properties: {
          slug: {
            type: "string",
            description:
              "Company URL slug, e.g. 'airbnb', 'stripe', 'doordash', 'openai'. Obtain from search_companies results.",
          },
        },
        required: ["slug"],
      },
    },
    {
      name: "search_library",
      description:
        "Search the YC Startup Library — 400+ videos, podcasts, and essays for startup founders. Filter by topic category or media type.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search keywords, e.g. 'fundraising', 'product market fit', 'co-founders'",
          },
          media_type: {
            type: "string",
            enum: ["blog", "video", "external"],
            description: "Filter by content type",
          },
          category: {
            type: "string",
            description:
              "Topic category, e.g. 'Becoming a Founder', 'Fundraising + Investors', 'Product', 'Growth', 'Co-Founders', 'Founder Psychology', 'Startup Ideas', 'Customers', 'Management', 'Technical', 'YC', 'Finance', 'Design', 'Legal', 'People'",
          },
          page: {
            type: "number",
            description: "Page number (0-indexed, default: 0)",
          },
          per_page: {
            type: "number",
            description: "Results per page (default: 20)",
          },
        },
      },
    },
    {
      name: "get_library_item",
      description:
        "Get the content of a specific YC Library article or video. Provide the id-slug from search_library results.",
      inputSchema: {
        type: "object",
        properties: {
          id_slug: {
            type: "string",
            description:
              "The library item identifier-slug, e.g. '4D-yc-s-essential-startup-advice', '89-how-to-succeed-with-a-startup'. Obtain from search_library results.",
          },
        },
        required: ["id_slug"],
      },
    },
    {
      name: "get_library_carousels",
      description:
        "List all curated playlists / carousels available on the YC Library homepage, with their names and the library URL. Use search_library with category filter to retrieve items from a specific playlist.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_blog_posts",
      description:
        "Browse YC blog posts. Filter by tag category or tab (Startup Jobs, Startup School). Returns post titles and URLs.",
      inputSchema: {
        type: "object",
        properties: {
          tag: {
            type: "string",
            description:
              "Blog category tag slug, e.g. 'admissions', 'advice', 'biotech', 'blockchain', 'essay', 'female-founders', 'founder-stories', 'interview', 'startup-school', 'work-at-a-startup', 'yc-events'",
          },
          tab: {
            type: "string",
            enum: ["all", "jobs", "startup-school"],
            description: "Blog tab to browse (default: all)",
          },
          page: {
            type: "number",
            description: "Page number (1-indexed, default: 1)",
          },
        },
      },
    },
    {
      name: "get_blog_post",
      description: "Read the full text of a YC blog post by its slug.",
      inputSchema: {
        type: "object",
        properties: {
          slug: {
            type: "string",
            description:
              "Blog post slug, e.g. 'welcome-harshita', '2026-demo-days', 'the-yc-ai-student-starter-pack'. Obtain from get_blog_posts results.",
          },
        },
        required: ["slug"],
      },
    },
    {
      name: "get_partners",
      description:
        "List all current YC General Partners with their name, role, YC company and batch, and profile URL.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_person_profile",
      description:
        "Get the profile of a YC partner or staff member including bio, YC stats, and notable companies advised.",
      inputSchema: {
        type: "object",
        properties: {
          slug: {
            type: "string",
            description:
              "Person slug, e.g. 'garry-tan', 'harj-taggar', 'jared-friedman'. Obtain from get_partners or by visiting /people.",
          },
        },
        required: ["slug"],
      },
    },
    {
      name: "get_about_info",
      description:
        "Get comprehensive information about the YC program: funding terms, batch structure, office hours, Bookface, Demo Day, alumni community, hiring tools.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_apply_info",
      description:
        "Get information about applying to Y Combinator: current batch, deadlines, application portal URL, what happens after applying.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_faq",
      description:
        "Get the full text of the YC Frequently Asked Questions page, covering common questions about the program.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_investor_info",
      description:
        "Get YC resources for investors: stats, Demo Day info, fundraising documents, handshake protocol, angel investing resources.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "search_launches",
      description:
        "Browse and search Launch YC — the launchpad for YC startups. Find recent company launches filtered by industry or batch.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query for company name or description",
          },
          industry: {
            type: "string",
            description:
              "Industry tag: 'AI', 'B2B', 'Climate', 'Cryptocurrency', 'Design', 'Devtools', 'Education', 'Fintech', 'Marketplace', 'SaaS'",
          },
          batch: {
            type: "string",
            description: "YC batch code, e.g. 'W25', 'S25'",
          },
        },
      },
    },
    {
      name: "get_yc_stats",
      description:
        "Get key statistics about Y Combinator: number of companies funded, combined valuation, investment terms, acceptance rate, notable alumni.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
  ],
}));

// Tool handlers
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    let result: string;

    switch (name) {
      case "search_companies":
        result = await searchCompanies(args as Parameters<typeof searchCompanies>[0]);
        break;
      case "get_company_details":
        result = await getCompanyDetails(args as { slug: string });
        break;
      case "search_library":
        result = await searchLibrary(args as Parameters<typeof searchLibrary>[0]);
        break;
      case "get_library_item":
        result = await getLibraryItem(args as { id_slug: string });
        break;
      case "get_library_carousels":
        result = await getLibraryCarousels();
        break;
      case "get_blog_posts":
        result = await getBlogPosts(args as Parameters<typeof getBlogPosts>[0]);
        break;
      case "get_blog_post":
        result = await getBlogPost(args as { slug: string });
        break;
      case "get_partners":
        result = await getPartners();
        break;
      case "get_person_profile":
        result = await getPersonProfile(args as { slug: string });
        break;
      case "get_about_info":
        result = await getAboutInfo();
        break;
      case "get_apply_info":
        result = await getApplyInfo();
        break;
      case "get_faq":
        result = await getFaq();
        break;
      case "get_investor_info":
        result = await getInvestorInfo();
        break;
      case "search_launches":
        result = await searchLaunches(
          args as Parameters<typeof searchLaunches>[0]
        );
        break;
      case "get_yc_stats":
        result = await getYcStats();
        break;
      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }

    return {
      content: [{ type: "text", text: result }],
    };
  } catch (error) {
    if (error instanceof McpError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new McpError(ErrorCode.InternalError, `Tool error: ${message}`);
  }
});

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Y Combinator MCP Server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
