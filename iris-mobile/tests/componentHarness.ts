// Executes actual TS/TSX modules. Only React hooks/JSX and native primitives are simulated.
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
export function harness(entry:string,overrides:Record<string,unknown>={}){
 const states=new Map<string,any[]>(),effects=new Map<string,any[]>(),cache=new Map<string,any>();let path='',cursor=0,pending:(()=>void)[]=[],seen=new Set<string>();
 const hooks={useState(init:any){const a=states.get(path)!;const i=cursor++;if(!(i in a))a[i]=typeof init==='function'?init():init;return [a[i],(v:any)=>{a[i]=typeof v==='function'?v(a[i]):v;}];},useRef(v:any){const a=states.get(path)!;const i=cursor++;return a[i]??(a[i]={current:v});},useEffect(fn:any,deps:any[]){const a=effects.get(path)!;const i=cursor++,old=a[i];if(!old||!deps||deps.some((v,j)=>v!==old.deps[j]))pending.push(()=>{old?.cleanup?.();a[i]={deps,cleanup:fn()};});},useContext(c:any){return c._currentValue;},createContext(v:any){return {_currentValue:v};},Fragment:'Fragment'};
 const jsx=(type:any,props:any,key:any)=>({type,props:props??{},key});
 const native=new Proxy({AppState:{currentState:'active',addEventListener:()=>({remove(){}})},StyleSheet:{create:(x:any)=>x},useWindowDimensions:()=>({fontScale:1,width:400,height:800}),Linking:{openURL(){}},Platform:{OS:'android'},AccessibilityInfo:{},findNodeHandle:()=>null},{get:(o:any,k:any)=>o[k]??String(k)});
 function load(file:string):any{
  if(cache.has(file))return cache.get(file);
  const req=createRequire(file),module={exports:{} as any};cache.set(file,module.exports);
  const require=(id:string)=>{if(id in overrides)return overrides[id];if(id==='react')return hooks;if(id==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:'Fragment'};if(id==='react-native')return native;if(id.startsWith('.')){let f=resolve(dirname(file),id);for(const ext of ['', '.ts','.tsx']){try{readFileSync(f+ext);return load(f+ext);}catch(e:any){if(e.code!=='ENOENT'&&e.code!=='EISDIR')throw e;}}}return req(id);};
  const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  new Function('require','module','exports','setTimeout',code)(require,module,module.exports,(fn:any,delay:number)=>{const timer=setTimeout(fn,delay);timer?.unref?.();return timer;});cache.set(file,module.exports);return module.exports;
 }
 const exports=load(resolve(entry));let tree:any;
 function walk(node:any,id:string):any{
  if(node==null||typeof node==='boolean')return null;if(Array.isArray(node))return node.map((n,i)=>walk(n,id+'/'+(n?.key??i)));if(typeof node!=='object')return node;
  if(typeof node.type==='function'){const prev=path,prevCursor=cursor;path=id+':'+node.type.name;cursor=0;seen.add(path);if(!states.has(path))states.set(path,[]);if(!effects.has(path))effects.set(path,[]);const out=walk(node.type(node.props),path);path=prev;cursor=prevCursor;return out;}
  return {...node,props:{...node.props,children:walk(node.props.children,id+'/children')}};
 }
 return {exports,render(name:string,props:any,flush=true){pending=[];seen=new Set();tree=walk({type:exports[name],props},'root');for(const [id,a] of effects)if(!seen.has(id)){a.forEach(e=>e?.cleanup?.());effects.delete(id);states.delete(id);}if(flush)pending.forEach(f=>f());return tree;},unmount(){for(const a of effects.values())a.forEach(e=>e?.cleanup?.());effects.clear();states.clear();},get tree(){return tree;},text(){const collect=(n:any):string=>Array.isArray(n)?n.map(collect).join(' '):typeof n==='object'&&n?collect(n.props?.children):typeof n==='string'||typeof n==='number'?String(n):'';return collect(tree);},buttons(){const out:any[]=[];function visit(n:any){if(Array.isArray(n))n.forEach(visit);else if(n&&typeof n==='object'){if(n.type==='Pressable')out.push(n.props);visit(n.props?.children);}}visit(tree);return out;}};
}
export const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
export function deferred<T>(){let resolve!:(x:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
