import type {
  NormalizedMediaItem,
  NormalizedPerformer,
  NormalizedSite,
} from '../types/metadata';

interface StashImage {
  url: string;
  width?: number;
  height?: number;
}

interface StashStudioRaw {
  id: string;
  name: string;
  images?: StashImage[];
  parent?: { name: string } | null;
}

interface StashPerformerRaw {
  id: string;
  name: string;
  disambiguation?: string;
  aliases?: string[];
  gender?: string;
  country?: string;
  birth_date?: string;
  images?: StashImage[];
}

interface StashSceneRaw {
  id: string;
  title?: string;
  details?: string;
  release_date?: string;
  duration?: number;
  code?: string;
  images?: StashImage[];
  studio?: StashStudioRaw | null;
  performers?: Array<{ as?: string | null; performer: StashPerformerRaw }>;
  tags?: Array<{ name: string }>;
}

function cleanNetworkName(name?: string | null): string | undefined {
  if (!name) return undefined;
  const cleaned = name.replace(/\s*\(network\)\s*$/i, '').trim();
  return cleaned || undefined;
}

function normalizeStashStudio(raw?: StashStudioRaw | null): NormalizedSite | undefined {
  if (!raw) return undefined;
  return {
    id: raw.id,
    source: 'stash',
    name: raw.name,
    logo: raw.images?.[0]?.url,
    network: cleanNetworkName(raw.parent?.name),
  };
}

function normalizeStashPerformer(
  raw: StashPerformerRaw,
  creditedAs?: string | null
): NormalizedPerformer {
  const cleanAs = creditedAs?.trim() || undefined;
  const aliases = Array.from(
    new Set([...(cleanAs ? [cleanAs] : []), ...(raw.aliases || [])].map((a) => a.trim()).filter(Boolean))
  );
  return {
    id: raw.id,
    source: 'stash',
    name: raw.name,
    creditedAs: cleanAs,
    image: raw.images?.[0]?.url,
    aliases: aliases.length ? aliases : undefined,
    gender: raw.gender,
    country: raw.country,
    birthYear: raw.birth_date ? raw.birth_date.slice(0, 4) : undefined,
  };
}

function normalizeStashScene(raw: StashSceneRaw): NormalizedMediaItem {
  const images = raw.images || [];
  const landscapeImages = images.filter((img) => img.width && img.height && img.width > img.height);
  const ordered = landscapeImages.length > 0 ? landscapeImages : images;
  const poster = ordered[0]?.url;
  const background = ordered[1]?.url || poster;
  return {
    id: raw.id,
    source: 'stash',
    kind: 'scene',
    title: raw.title || 'Untitled Scene',
    description: raw.details || undefined,
    date: raw.release_date ? raw.release_date.slice(0, 10) : undefined,
    durationSeconds: raw.duration,
    poster,
    background,
    site: normalizeStashStudio(raw.studio),
    performers: (raw.performers || []).map((p) => normalizeStashPerformer(p.performer, p.as)),
    tags: (raw.tags || []).map((t) => t.name),
    code: raw.code || undefined,
  };
}

const SCENE_FIELDS = `
  id
  title
  details
  release_date
  duration
  code
  images { url width height }
  studio { id name images { url } parent { name } }
  performers { as performer { id name aliases gender country birth_date images { url } } }
  tags { name }
`;

const CURATED_STRAIGHT_STUDIOS = [
  'Vixen',
  'Blacked',
  'Blacked Raw',
  'Tushy',
  'Deeper',
  'Slayed',
  'Brazzers',
  'Naughty America',
  'Reality Kings',
  'Bang Bros',
  'Evil Angel',
  'Jules Jordan',
  'Digital Playground',
  'Twistys',
  'Mofos',
  'TeamSkeet',
  'Nubile Films',
  'Pure Taboo',
  'Wicked',
  'Sweet Sinner',
];

export class StashDbClient {
  constructor(
    private readonly endpoint: string,
    private readonly apiKey: string
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.endpoint && this.apiKey);
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ApiKey: this.apiKey,
        'User-Agent': 'NuvioAdultAddon/1.0',
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) {
      throw new Error(`StashDB GraphQL ${res.status}`);
    }
    const json = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (json.errors?.length) {
      throw new Error(`StashDB error: ${json.errors[0].message}`);
    }
    if (!json.data) {
      throw new Error('StashDB returned empty data');
    }
    return json.data;
  }

  async listScenes(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    studioId?: string;
    performerId?: string;
    tagId?: string;
    tagIds?: string[];
    tagModifier?: 'INCLUDES' | 'INCLUDES_ALL';
    sort?: 'TRENDING' | 'POPULARITY' | 'DATE';
    favorites?: 'ALL' | 'PERFORMER' | 'STUDIO';
  } = {}): Promise<NormalizedMediaItem[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 40,
      sort: opts.sort ?? 'TRENDING',
      direction: 'DESC',
    };
    if (opts.q) input.text = opts.q;
    if (opts.studioId) input.studios = { value: [opts.studioId], modifier: 'INCLUDES' };
    if (opts.performerId) input.performers = { value: [opts.performerId], modifier: 'INCLUDES' };
    if (opts.tagIds && opts.tagIds.length > 0) {
      input.tags = { value: opts.tagIds, modifier: opts.tagModifier ?? 'INCLUDES' };
    } else if (opts.tagId) {
      input.tags = { value: [opts.tagId], modifier: 'INCLUDES' };
    }
    if (opts.favorites) input.favorites = opts.favorites;

    const data = await this.gql<{ queryScenes: { scenes: StashSceneRaw[] } }>(
      `query QueryScenes($input: SceneQueryInput!) {
        queryScenes(input: $input) { scenes { ${SCENE_FIELDS} } }
      }`,
      { input }
    );
    return (data.queryScenes?.scenes || []).map(normalizeStashScene);
  }

  async findTagId(tagName: string): Promise<string | null> {
    try {
      const data = await this.gql<{ queryTags: { tags: Array<{ id: string; name: string }> } }>(
        `query QueryTags($input: TagQueryInput!) {
          queryTags(input: $input) { tags { id name } }
        }`,
        { input: { name: tagName, per_page: 5 } }
      );
      const tags = data.queryTags?.tags || [];
      if (tags.length === 0) return null;
      const exact = tags.find((t) => t.name.toLowerCase() === tagName.toLowerCase());
      return (exact || tags[0]).id;
    } catch {
      return null;
    }
  }

  async getScene(id: string): Promise<NormalizedMediaItem | null> {
    try {
      const data = await this.gql<{ findScene: StashSceneRaw | null }>(
        `query FindScene($id: ID!) { findScene(id: $id) { ${SCENE_FIELDS} } }`,
        { id }
      );
      return data.findScene ? normalizeStashScene(data.findScene) : null;
    } catch {
      return null;
    }
  }

  async listPerformers(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    femaleOnly?: boolean;
    isFavorite?: boolean;
  } = {}): Promise<NormalizedPerformer[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 30,
      sort: 'POPULARITY',
      direction: 'DESC',
    };
    if (opts.q) input.name = opts.q;
    if (opts.femaleOnly) input.gender = 'FEMALE';
    if (opts.isFavorite) input.is_favorite = true;

    const data = await this.gql<{ queryPerformers: { performers: StashPerformerRaw[] } }>(
      `query QueryPerformers($input: PerformerQueryInput!) {
        queryPerformers(input: $input) {
          performers { id name aliases gender country birth_date images { url } }
        }
      }`,
      { input }
    );
    return (data.queryPerformers?.performers || []).map((p) => normalizeStashPerformer(p));
  }

  async getPerformer(id: string): Promise<NormalizedPerformer | null> {
    try {
      const data = await this.gql<{ findPerformer: StashPerformerRaw | null }>(
        `query FindPerformer($id: ID!) {
          findPerformer(id: $id) { id name aliases gender country birth_date images { url } }
        }`,
        { id }
      );
      return data.findPerformer ? normalizeStashPerformer(data.findPerformer) : null;
    } catch {
      return null;
    }
  }

  async listStudios(opts: {
    page?: number;
    perPage?: number;
    q?: string;
    isFavorite?: boolean;
  } = {}): Promise<NormalizedSite[]> {
    const input: Record<string, unknown> = {
      page: opts.page ?? 1,
      per_page: opts.perPage ?? 25,
    };
    if (opts.q) input.name = opts.q;
    if (opts.isFavorite) input.is_favorite = true;

    const data = await this.gql<{ queryStudios: { studios: StashStudioRaw[] } }>(
      `query QueryStudios($input: StudioQueryInput!) {
        queryStudios(input: $input) {
          studios { id name images { url } parent { name } }
        }
      }`,
      { input }
    );
    return (data.queryStudios?.studios || [])
      .map(normalizeStashStudio)
      .filter((s): s is NormalizedSite => Boolean(s));
  }

  /**
   * Resolves popular mainstream straight studios with logos for the Studios browse shelf.
   */
  async listPopularStudios(): Promise<NormalizedSite[]> {
    const lookups = await Promise.all(
      CURATED_STRAIGHT_STUDIOS.map(async (studioName) => {
        try {
          const matches = await this.listStudios({ q: studioName, perPage: 5 });
          return (
            matches.find((m) => m.name.toLowerCase() === studioName.toLowerCase()) || matches[0]
          );
        } catch {
          return undefined;
        }
      })
    );
    const seen = new Set<string>();
    const results: NormalizedSite[] = [];
    for (const s of lookups) {
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        results.push(s);
      }
    }
    return results;
  }

  async getStudio(id: string): Promise<NormalizedSite | null> {
    try {
      const data = await this.gql<{ findStudio: StashStudioRaw | null }>(
        `query FindStudio($id: ID!) {
          findStudio(id: $id) { id name images { url } parent { name } }
        }`,
        { id }
      );
      return normalizeStashStudio(data.findStudio) ?? null;
    } catch {
      return null;
    }
  }
}
