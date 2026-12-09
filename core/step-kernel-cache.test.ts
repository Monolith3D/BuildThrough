// Offline refusal checks for the dependency the real STEP integration uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {kernelFixture} from '../scripts/cache-step-kernel.ts';

test('the kernel test skips without a cached kernel, fails when it is required, and refuses altered files',()=>{
  const root=mkdtempSync(join(tmpdir(),'step-kernel-test-'));
  try{
    assert.equal(kernelFixture(root).missing.length,2);
    // The kernel test runs as its own node:test process. NODE_TEST_CONTEXT, set when this file runs
    // under the test runner, would make it report to this process's runner instead of its own stdout.
    const env: NodeJS.ProcessEnv={...process.env,STEP_ASSEMBLER_WORK:root};
    delete env['NODE_TEST_CONTEXT'];
    const run=(args:string[]=[])=>spawnSync(process.execPath,['--test-reporter=tap','core/step-assembly-kernel.test.ts',...args],{
      encoding:'utf8',env
    });
    const optional=run();
    assert.equal(optional.status,0,optional.stdout+optional.stderr);
    assert.match(optional.stdout,/SKIPPED/);
    assert.match(optional.stdout,/# SKIP no complete STEP kernel at /);
    assert.match(optional.stdout,/^# pass 0$/m);
    const required=run(['--require-step-kernel']);
    assert.equal(required.status,1,required.stdout+required.stderr);
    assert.match(required.stdout,/cache-step-kernel.ts/);
    assert.match(required.stdout,/^# fail 1$/m);
    mkdirSync(join(root,'cache'));
    writeFileSync(join(root,'cache','replicad_single.js'),'throw new Error("must not execute altered glue")');
    assert.deepEqual(kernelFixture(root).missing,['replicad_single.wasm']);
    writeFileSync(join(root,'cache','replicad_single.wasm'),'not the pinned kernel');
    assert.throws(()=>kernelFixture(root),/content mismatch/);
    const corrupt=run();
    assert.equal(corrupt.status,1,corrupt.stdout+corrupt.stderr);
    assert.match(corrupt.stderr,/content mismatch/);
  }finally{
    rmSync(root,{recursive:true,force:true});
  }
});
