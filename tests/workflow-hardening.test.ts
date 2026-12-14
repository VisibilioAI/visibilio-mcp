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
});
