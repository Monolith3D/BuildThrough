import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('project text has no em dash', () => {
  const root=fileURLToPath(new URL('..',import.meta.url));
  const textExtensions=new Set(['.css','.html','.js','.json','.md','.mjs','.ps1','.py','.ts','.txt','.yaml','.yml']);
  const excludedDirectories=new Set(['.git','.venv','components','node_modules']);
  const literalAndEntity=[
    String.fromCodePoint(0x2014),
    '&m'+'dash;',
    '&#'+'8212;',
    '&#x'+'2014;',
  ];
  // TypeScript sources legitimately write unicode escape literals in validators and JSON
  // escape tests, so .ts files forbid literal U+2014 and HTML entities while other text
  // files also forbid the backslash-u escape form.
  const allForbidden=[...literalAndEntity,'\\u'+'2014'];
  const violations: string[]=[];

  function scan(directory: string){
    for(const entry of readdirSync(directory,{withFileTypes:true})){
      if(entry.isDirectory()){
        if(!excludedDirectories.has(entry.name)) scan(join(directory,entry.name));
        continue;
      }
      const ext=extname(entry.name).toLowerCase();
      if(!entry.isFile()||!textExtensions.has(ext)) continue;
      const path=join(directory,entry.name);
      const text=readFileSync(path,'utf8').toLowerCase();
      const tokens=ext==='.ts'?literalAndEntity:allForbidden;
      if(tokens.some(token=>text.includes(token.toLowerCase()))) violations.push(path.slice(root.length+1));
    }
  }

  scan(root);
  assert.deepEqual(violations,[],'project text must not contain the blacklisted em dash character or encoded forms');
});
