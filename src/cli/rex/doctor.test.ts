import { describe, expect, it } from 'vitest';

import {
  canRun,
  darwinSupported,
  describeSignature,
  formatReport,
  hasPluginBlock,
  type Check,
} from './doctor.js';

describe('hasPluginBlock', () => {
  it('finds the installer marker on a line of its own', () => {
    expect(hasPluginBlock('local x = 1\n-- >>> difit >>>\ndofile("p")\n-- <<< difit <<<\n')).toBe(
      true,
    );
    expect(hasPluginBlock('-- see "-- >>> difit >>>" in the docs\n')).toBe(false);
    expect(hasPluginBlock('')).toBe(false);
  });
});

describe('describeSignature', () => {
  it('names the authority, or says ad-hoc', () => {
    expect(describeSignature('Executable=/h\nSignature=adhoc\nTeamIdentifier=not set\n')).toBe(
      'ad-hoc signed',
    );
    expect(
      describeSignature(
        'Authority=Developer ID Application: Example (ABC)\nAuthority=Apple Root CA\n',
      ),
    ).toBe('signed by Developer ID Application: Example (ABC)');
  });
});

describe('darwinSupported', () => {
  it('needs Darwin 22 (macOS 13) or later', () => {
    expect(darwinSupported('22.1.0')).toBe(true);
    expect(darwinSupported('25.0.0')).toBe(true);
    expect(darwinSupported('21.6.0')).toBe(false);
    expect(darwinSupported('')).toBe(false);
  });
});

describe('report', () => {
  const ok: Check = { label: 'tmux', status: 'ok', detail: 'not inside tmux' };
  const warn: Check = {
    label: 'Rex plugin',
    status: 'warn',
    detail: 'not in /c/init.lua',
    hint: 'Optional: difit rex install',
  };
  const fail: Check = {
    label: 'helper quarantine',
    status: 'fail',
    detail: 'quarantined',
    hint: "xattr -d com.apple.quarantine '/h'",
  };

  it('can run with warnings but not with a failure', () => {
    expect(canRun([ok, warn])).toBe(true);
    expect(canRun([ok, fail, warn])).toBe(false);
  });

  it('prints each check with the hint under anything not ok', () => {
    expect(formatReport([ok, warn, fail])).toBe(
      [
        'difit rex doctor',
        '  ok    tmux: not inside tmux',
        '  warn  Rex plugin: not in /c/init.lua',
        '        Optional: difit rex install',
        '  FAIL  helper quarantine: quarantined',
        "        xattr -d com.apple.quarantine '/h'",
        "The pane can't run here (helper quarantine); `difit rex pane` opens the browser instead.",
        '',
      ].join('\n'),
    );
    expect(formatReport([ok])).toContain('The pane can run here.');
  });
});
