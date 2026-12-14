import { z } from 'zod';
import {
  defineTool,
  hasAnyArg,
  isoDate,
  mutating,
  openWorld,
  optionalProductId,
  pick,
  readOnly,
  requireNumberArg,
  requireStringArg,
  resolveProductId,
  unwrapData,
  type ToolDefinition,
} from './_define.js';
import { asArray, fields, line, listOrEmpty, nameOf, truncate, type Row } from './_format.js';

function isUnscored(signal: Row): boolean {
  const breakdown = signal.score_breakdown;
  if (typeof breakdown !== 'object' || breakdown === null || Array.isArray(breakdown)) {
    return false;
  }
  const record = breakdown as Record<string, unknown>;
  return record.unscored === true || Object.keys(record).length === 0;
}

function scoreSegment(signal: Row): string | undefined {
  if (isUnscored(signal)) return 'not scored';
  return typeof signal.relevance_score === 'number'
    ? `score: ${signal.relevance_score}`
    : undefined;
}

function signalLine(signal: Row): string {
  return line(nameOf(signal), 'signal_id', signal.id, [
    scoreSegment(signal),
    typeof signal.source_name === 'string' ? signal.source_name : undefined,
    typeof signal.scanned_at === 'string' ? signal.scanned_at.slice(0, 10) : undefined,
    typeof signal.url === 'string' ? signal.url : undefined,
  ]);
}

const SOURCE_TYPES = ['rss', 'website', 'youtube', 'x', 'reddit'] as const;

const DEFAULT_SIGNAL_LIMIT = 50;

const listSignals = defineTool({
  name: 'list_signals',
  title: 'List signals',
  description:
    'List scored market signals (news, posts, trends) scanned from the product sources: what is worth writing about now. Sorted by relevance by default.',
  inputSchema: {
    product_id: z.number().int().optional().describe('Defaults to the active product'),
    min_score: z.number().min(0).max(100).optional(),
    unused_only: z.boolean().optional().describe('Only signals not yet turned into content'),
    source_type: z.enum(SOURCE_TYPES).optional(),
    topic: z.string().optional(),
    since: isoDate('since').optional().describe('ISO date'),
    sort: z.enum(['relevance', 'newest', 'oldest']).optional(),
    limit: z.number().int().min(1).max(DEFAULT_SIGNAL_LIMIT).optional(),
  },
  annotations: readOnly,
  handler: async (args, session) => {
    const productId = optionalProductId(args, session);
    const limit = typeof args.limit === 'number' ? args.limit : DEFAULT_SIGNAL_LIMIT;
    const signals = asArray<Row>(
      unwrapData(
        await session.client.get('/api/v2/signals', {
          ...(productId !== undefined ? { product_id: productId } : {}),
          limit,
          ...(pick(args, [
            'min_score',
            'unused_only',
            'source_type',
            'topic',
            'since',
            'sort',
          ]) as Record<string, string | number | boolean>),
        })
      )
    );
    return listOrEmpty(
      `Signals (${signals.length}):`,
      signals.map(signalLine),
      'No signals match. Scan a source with scan_source or relax the filters.'
    );
  },
});

const getSignal = defineTool({
  name: 'get_signal',
  title: 'Get signal',
  description:
    'Read one signal in full: summary, topics, suggested actions, content angles and source.',
  inputSchema: { signal_id: z.number().int() },
  annotations: readOnly,
  handler: async (args, session) => {
    const signalId = requireNumberArg(args, 'signal_id');
    const signal = unwrapData<Row>(await session.client.get(`/api/v2/signals/${signalId}`));
    return fields([
      ['Signal', signal.title],
      ['signal_id', signal.id],
      ['score', isUnscored(signal) ? 'not scored' : signal.relevance_score],
      ['source', signal.source_name],
      ['url', signal.url],
      ['scanned_at', signal.scanned_at],
      ['summary', signal.summary],
      ['topics', signal.topics],
      ['content_type', signal.content_type],
      ['suggested_actions', signal.suggested_actions],
      ['content_angles', signal.content_angles],
      ['reasoning', signal.reasoning],
      ['used_in', signal.used_in],
    ]);
  },
});

const generateFromSignal = defineTool({
  name: 'generate_from_signal',
  title: 'Generate from signal',
  description:
    'Turn a signal into content (e.g. output_types ["linkedin_post","blog_article"]). Returns an execution id; follow it with get_workflow_status, then save with create_content_item(type, source_execution_id, signal_id). Pass signal_id so the signal is marked used and is not suggested again.',
  inputSchema: {
    signal_id: z.number().int(),
    output_types: z
      .array(z.string())
      .min(1)
      .describe('e.g. linkedin_post, blog_article, tweet, newsletter'),
    additional_context: z
      .string()
      .max(2000)
      .optional()
      .describe('Optional extra instructions, at most 2000 characters'),
    language: z.enum(['en', 'bg', 'de']).optional(),
  },
  annotations: mutating,
  handler: async (args, session) => {
    const signalId = requireNumberArg(args, 'signal_id');
    const result = unwrapData<Row>(
      await session.client.post(
        `/api/v2/signals/${signalId}/generate`,
        pick(args, ['output_types', 'additional_context', 'language'])
      )
    );
    return `Generation started from signal ${signalId}: execution_id ${String(result.execution_id)} (${String(result.state)}). Call get_workflow_status(execution_id) to follow it; it returns at once, so call it again while it reports the run is still going. When it is done, save the result with create_content_item(type, source_execution_id, signal_id: ${signalId}) so signal ${signalId} is marked used and is not suggested again.`;
  },
});

const addSignalToPlan = defineTool({
  name: 'add_signal_to_plan',
  title: 'Add signal to plan',
  description:
    'Insert a signal as a planned topic into the current content plan of its product, under a content pillar. If the plan has no free slot, nothing is added.',
  inputSchema: { signal_id: z.number().int(), pillar: z.string().min(1) },
  annotations: mutating,
  handler: async (args, session) => {
    const signalId = requireNumberArg(args, 'signal_id');
    const result = unwrapData<Row>(
      await session.client.post(`/api/v2/signals/${signalId}/add-to-plan`, {
        pillar: requireStringArg(args, 'pillar'),
      })
    );
    const plannedTopicId = result.planned_topic_id ?? result.plannedTopicId;
    const topicId = plannedTopicId ? String(plannedTopicId) : null;
    if (!topicId) {
      return `Signal ${signalId} was not added to the plan: it already has its target number of posts for the coming week and no open slot in the next four weeks. Nothing was created.`;
    }
    if (result.action === 'existing') {
      return `Signal ${signalId} was already in the plan (topic_id: ${topicId}). View it with list_planned_topics.`;
    }
    if (result.action === 'inserted_unscheduled') {
      return `Signal ${signalId} added without a date to the plan (topic_id: ${topicId}). View it with list_planned_topics.`;
    }
    const how =
      result.action === 'replaced' ? 'replacing a placeholder topic' : 'as a new planned topic';
    return `Signal ${signalId} added to the plan ${how} (topic_id: ${topicId}). View it with list_planned_topics.`;
  },
});

const dismissSignal = defineTool({
  name: 'dismiss_signal',
  title: 'Dismiss signal',
  description: 'Hide a signal from the list (undo with undo=true).',
  inputSchema: { signal_id: z.number().int(), undo: z.boolean().optional() },
  annotations: mutating,
  handler: async (args, session) => {
    const signalId = requireNumberArg(args, 'signal_id');
    const result = unwrapData<Row>(
      await session.client.patch(`/api/v2/signals/${signalId}/dismiss`, pick(args, ['undo']))
    );
    return result.dismissed === false
      ? `Signal ${signalId} restored.`
      : `Signal ${signalId} dismissed.`;
  },
});

const getSignalStats = defineTool({
  name: 'get_signal_stats',
  title: 'Get signal stats',
  description:
    'Counts for the signal pipeline: active sources, items scanned in 24h, pending signals, scheduled content.',
  inputSchema: { product_id: z.number().int().optional() },
  annotations: readOnly,
  handler: async (args, session) => {
    const productId = optionalProductId(args, session);
    const stats = unwrapData<Row>(
      await session.client.get(
        '/api/v2/signals/stats',
        productId !== undefined ? { product_id: productId } : undefined
      )
    );
    return fields([
      ['active_sources', stats.active_sources],
      ['items_scanned_24h', stats.items_scanned_24h],
      ['pending_signals', stats.pending_signals],
      ['scheduled_content', stats.scheduled_content],
    ]);
  },
});

const listSources = defineTool({
  name: 'list_sources',
  title: 'List sources',
  description:
    'List the content sources (RSS feeds, websites, social feeds) the organization scans for signals.',
  inputSchema: { type: z.enum(SOURCE_TYPES).optional(), is_active: z.boolean().optional() },
  annotations: readOnly,
  handler: async (args, session) => {
    const sources = asArray<Row>(
      unwrapData(
        await session.client.get(
          '/api/v2/sources',
          pick(args, ['type', 'is_active']) as Record<string, string | boolean>
        )
      )
    );
    return listOrEmpty(
      `Sources (${sources.length}):`,
      sources.map((s) =>
        line(nameOf(s), 'source_id', s.id, [
          typeof s.type === 'string' ? s.type : undefined,
          typeof s.url === 'string' ? s.url : undefined,
          s.is_active === false ? 'inactive' : undefined,
          typeof s.last_scanned_at === 'string'
            ? `last scan: ${s.last_scanned_at.slice(0, 10)}`
            : undefined,
          typeof s.items_count === 'number' ? `items: ${s.items_count}` : undefined,
          typeof s.last_error === 'string' && s.last_error
            ? `error: ${truncate(s.last_error, 60)}`
            : undefined,
          typeof s.error_category === 'string' && s.error_category
            ? `cause: ${s.error_category}`
            : undefined,
        ])
      ),
      hasAnyArg(args, ['type', 'is_active'])
        ? 'No sources match the filter. Remove the type/is_active filter to see all sources.'
        : 'No sources yet. Add one with create_source.'
    );
  },
});

const createSource = defineTool({
  name: 'create_source',
  title: 'Create source',
  description: 'Add a source to scan for signals (rss, website, youtube, x, reddit).',
  inputSchema: {
    name: z.string().min(1),
    type: z.enum(SOURCE_TYPES),
    url: z.string().url(),
    scan_frequency_minutes: z.number().int().min(15).optional(),
    priority: z.number().int().min(1).max(10).optional(),
  },
  annotations: openWorld,
  handler: async (args, session) => {
    requireStringArg(args, 'name');
    requireStringArg(args, 'url');
    const source = unwrapData<Row>(
      await session.client.post(
        '/api/v2/sources',
        pick(args, ['name', 'type', 'url', 'scan_frequency_minutes', 'priority'])
      )
    );
    return `Source created.\n${line(nameOf(source), 'source_id', source.id, [typeof source.type === 'string' ? source.type : undefined, typeof source.url === 'string' ? source.url : undefined])}\nScan it now with scan_source(source_id: ${String(source.id)}).`;
  },
});

const scanSource = defineTool({
  name: 'scan_source',
  title: 'Scan source',
  description:
    'Scan a source now and score the new items as signals for a product. Returns a job id at once; follow it with get_generation_job_status until it completes, then the scored items appear as signals (see list_signals). Retrying the same request never rescans the source twice.',
  inputSchema: { source_id: z.number().int(), product_id: z.number().int().optional() },
  annotations: openWorld,
  handler: async (args, session) => {
    const sourceId = requireNumberArg(args, 'source_id');
    const productId = resolveProductId(args, session);
    const started = (await session.client.post(`/api/v2/sources/${sourceId}/scan-async`, {
      product_id: productId,
    })) as { job_id?: number | string; status?: string };
    const jobId = String(started.job_id ?? '');
    return `Scan started: job ${jobId} (${String(started.status ?? 'running')}). Call get_generation_job_status(job_id: "${jobId}") until it completes; the scored items then appear as signals (see list_signals).`;
  },
});

export const signalTools: readonly ToolDefinition[] = [
  listSignals,
  getSignal,
  generateFromSignal,
  addSignalToPlan,
  dismissSignal,
  getSignalStats,
  listSources,
  createSource,
  scanSource,
];
