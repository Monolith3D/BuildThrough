const DOC_PROBLEM_LIMIT=12;

export function isRecord(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}

export function childPath(parent:string,key:string|number):string{
  if(typeof key==='number') return parent+'['+key+']';
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? (parent?parent+'.'+key:key) : parent+'['+JSON.stringify(key)+']';
}

export function problemAt(path:string,message:string):string{
  return (path||'document')+': '+message;
}

function typeName(value:unknown):string{
  if(value===null) return 'null';
  if(Array.isArray(value)) return 'an array';
  return 'a '+typeof value;
}

export function requireFiniteNumber(value:unknown,path:string):string[]{
  return typeof value==='number'&&Number.isFinite(value) ? [] : [problemAt(path,'must be a finite number, not '+typeName(value))];
}

export function requireString(value:unknown,path:string,{nonEmpty=false}:{nonEmpty?:boolean}={}):string[]{
  if(typeof value!=='string') return [problemAt(path,'must be a string, not '+typeName(value))];
  if(nonEmpty&&!value.trim()) return [problemAt(path,'must not be empty')];
  return [];
}

export function requireBoolean(value:unknown,path:string):string[]{
  return typeof value==='boolean' ? [] : [problemAt(path,'must be true or false, not '+typeName(value))];
}

export function requireArray(value:unknown,path:string):string[]{
  return Array.isArray(value) ? [] : [problemAt(path,'must be an array, not '+typeName(value))];
}

export function requireRecord(value:unknown,path:string):string[]{
  return isRecord(value) ? [] : [problemAt(path,'must be an object, not '+typeName(value))];
}

export function requireStringArray(value:unknown,path:string,{nonEmpty=false}:{nonEmpty?:boolean}={}):string[]{
  const problems=requireArray(value,path);
  if(problems.length) return problems;
  (value as unknown[]).forEach((entry,index)=>{ problems.push(...requireString(entry,childPath(path,index),{nonEmpty})); });
  return problems;
}

export function requireStringMap(value:unknown,path:string,{nonEmptyValues=false}:{nonEmptyValues?:boolean}={}):string[]{
  const problems=requireRecord(value,path);
  if(problems.length) return problems;
  for(const [key,entry] of Object.entries(value as Record<string,unknown>)){
    problems.push(...requireString(entry,childPath(path,key),{nonEmpty:nonEmptyValues}));
  }
  return problems;
}

export function requireEnum(value:unknown,path:string,allowed:readonly string[]):string[]{
  if(typeof value!=='string') return [problemAt(path,'must be a string, not '+typeName(value))];
  return allowed.includes(value) ? [] : [problemAt(path,'must be one of '+allowed.join(', ')+', not '+JSON.stringify(value))];
}

export function documentRefusal(label:string,file:string,problems:readonly string[]):Error{
  const quoted=problems.slice(0,DOC_PROBLEM_LIMIT);
  const more=problems.length-quoted.length;
  const tail=more>0 ? ' (and '+more+' more)' : '';
  const where=file ? ' ('+file+')' : '';
  const count=problems.length===1 ? '1 problem' : problems.length+' problems';
  return new Error(label+where+' cannot be loaded - '+count+': '+quoted.join('; ')+tail);
}
