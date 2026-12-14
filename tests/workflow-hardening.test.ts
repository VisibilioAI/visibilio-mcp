import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS_DIR = join(__dirname, '..', '.github', 'workflows');

function readWorkflows(): ReadonlyArray<{ readonly file: string; readonly text: string }> {
  return readdirSync(WORKFLOWS_DIR)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => ({ file, text: readFileSync(join(WORKFLOWS_DIR, file), 'utf8') }));
}

function remoteActionRefs(text: string): ReadonlyArray<string> {
  return [...text.matchAll(/^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)/gm)]
    .map((match) => match[1] ?? '')
    .filter((ref) => !ref.startsWith('./') && !ref.startsWith('docker://'));
}

function jobsOf(text: string): ReadonlyArray<{ readonly name: string; readonly body: string }> {
  const jobsSection = text.split(/^jobs:\s*$/m)[1] ?? '';
  return [...jobsSection.matchAll(/^ {2}([\w-]+):\s*\n((?:(?: {4}.*)?\n)*)/gm)].map((match) => ({
    name: match[1] ?? '',
    body: match[2] ?? '',
  }));
}

function jobsWithoutEnvironment(isGuarded: (jobBody: string) => boolean): ReadonlyArray<string> {
  return readWorkflows().flatMap(({ file, text }) =>
    jobsOf(text)
      .filter(({ body }) => isGuarded(body))
      .filter(({ body }) => !/^ {4}environment:/m.test(body))
      .map(({ name }) => `${file}: ${name}`)
  );
}

describe('workflow hardening ratchet — every file in .github/workflows', () => {
  // Regression guard — already passes; stops the ratchet from passing on an empty directory.
  it('finds the workflow files it guards', () => {
    expect(readWorkflows().length).toBeGreaterThan(0);
  });

  it('pins every remote action to a full commit SHA', () => {
    const unpinned = readWorkflows().flatMap(({ file, text }) =>
      remoteActionRefs(text)
        .filter((ref) => !/@[0-9a-f]{40}$/.test(ref))
        .map((ref) => `${file}: ${ref}`)
    );

    expect(unpinned).toEqual([]);
  });

  it('declares an explicit top-level permissions block instead of the default token scope', () => {
    const withoutPermissions = readWorkflows()
      .filter(({ text }) => !/^permissions:/m.test(text))
      .map(({ file }) => file);

    expect(withoutPermissions).toEqual([]);
  });

  it('passes no long-lived cloud credential to a sign-in action', () => {
    const withStoredKey = readWorkflows()
      .filter(({ text }) => /^\s*credentials_json:/m.test(text))
      .map(({ file }) => file);

    expect(withStoredKey).toEqual([]);
  });

  it('runs every deployed service as an identity other than the one the workflow signs in as', () => {
    const sharedIdentities = readWorkflows().flatMap(({ file, text }) => {
      const runtimeAccounts = [...text.matchAll(/--service-account=(\S+)/g)].map((m) => m[1]);
      if (runtimeAccounts.length === 0) return [];
      const signInAccount = /^\s*service_account:\s*['"]?([^\s'"#]+)/m.exec(text)?.[1];
      if (signInAccount === undefined) return [`${file}: signs in as an undeclared account`];
      return runtimeAccounts
        .filter((account) => account === signInAccount)
        .map((account) => `${file}: ${account}`);
    });

    expect(sharedIdentities).toEqual([]);
  });

  // Regression guard — already passes; the OIDC token that workload identity needs is
  // requested only by id-token: write, and a job-level permissions block would replace it.
  it('grants id-token: write to every workflow that signs in with workload identity', () => {
    const withoutIdToken = readWorkflows()
      .filter(({ text }) => /^\s*workload_identity_provider:/m.test(text))
      .filter(({ text }) => {
        const topLevel = /^permissions:\n((?:[ \t]+\S.*\n)+)/m.exec(text)?.[1] ?? '';
        const jobLevelOverride = /^[ \t]+permissions:/m.test(text);
        return !/^\s+id-token:\s*write\s*$/m.test(topLevel) || jobLevelOverride;
      })
      .map(({ file }) => file);

    expect(withoutIdToken).toEqual([]);
  });

  // Regression guard — already passes; GitHub creates an unknown environment name on first
  // use with no protection, so a typo or a new name would silently drop the required review.
  it('uses only the environments that exist and are protected', () => {
    const PROTECTED = ['production', 'npm'];
    const unknown = readWorkflows().flatMap(({ file, text }) =>
      [...text.matchAll(/^\s+environment:[ \t]*(\S.*)?\n(?:\s+name:[ \t]*(\S.*))?/gm)]
        .map((match) => (match[1] ?? match[2] ?? '').trim().replace(/^['"]|['"]$/g, ''))
        .filter((name) => !PROTECTED.includes(name))
        .map((name) => `${file}: ${name}`)
    );

    expect(unknown).toEqual([]);
  });

  it('runs every job that signs in to a cloud provider in a protected environment', () => {
    expect(jobsWithoutEnvironment((body) => /^\s*workload_identity_provider:/m.test(body))).toEqual(
      []
    );
  });

  it('runs every job that publishes a package in a protected environment', () => {
    expect(jobsWithoutEnvironment((body) => /\bnpm publish\b/.test(body))).toEqual([]);
  });
});
