import { describe, it, expect } from 'vitest';
import { allTools } from '../../src/tools/index.js';

function toFieldDescription(): string | undefined {
  const tool = allTools.find((candidate) => candidate.name === 'get_published_feed');
  if (!tool) throw new Error('get_published_feed is not registered');
  return tool.inputSchema.to?.description;
}

describe('get_published_feed window documentation', () => {
  it('documents that the "to" day is included', () => {
    const description = toFieldDescription();
    expect(description).toBeTypeOf('string');
    expect(description!.toLowerCase()).toContain('inclusive');
    expect(description!.toLowerCase()).not.toContain('exclusive');
  });

  it('does not tell callers to pass the next day', () => {
    const description = toFieldDescription();
    expect(description).toBeTypeOf('string');
    expect(description!.toLowerCase()).not.toMatch(/next day/);
  });
});
