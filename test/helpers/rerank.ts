// Only the card and GroveIndex's hardware/download calls stand in. Import the installed
// package too so an incomplete optional release fails just as it does on a real machine.
export function fakeCard(provider?: "cuda" | "coreml", fail = false) {
  const code = `
    import {registerHooks} from "node:module";
    registerHooks({
      load(url,context,next) {
        if(/\\/rerank-card\\.(js|ts)$/.test(url))
          return {shortCircuit:true,format:"module",source:'export const card=()=>${JSON.stringify(provider)}'};
        return next(url,context);
      },
      resolve(name,context,next) {
        if(name!=="@clockgrove/groveindex" || !context.parentURL?.includes("rerank-model.")) return next(name,context);
        const real=next(name,context).url;
        const sdk=\`
          import {GTE_RERANKER_MANIFEST} from "\${real}";
          export {GTE_RERANKER_MANIFEST};
          let ready=${provider === "coreml"};
          export async function installCuda(){console.log("install CUDA");}
          export async function probeCuda(){ready=true;return {available:true};}
          export async function setupModel({manifest,modelsDir}){
            if(!ready || manifest!==GTE_RERANKER_MANIFEST)throw Error("wrong model or order");
            if(${fail}) throw Error("download failed");
            (await import("node:fs")).writeFileSync(modelsDir+"/weights","");
            console.log("install model");
          }
          export async function loadReranker(){
            return Object.assign(async(q,texts)=>texts.map(()=>1),{provider:"${provider}",dispose:async()=>{}});
          }
        \`;
        return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(sdk)};
      }
    });
  `;
  return "--import=data:text/javascript," + encodeURIComponent(code);
}
