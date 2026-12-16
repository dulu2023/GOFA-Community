import type { FastifyInstance } from "fastify";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep, extname } from "node:path";

const mime: Record<string,string> = {
  ".html":"text/html; charset=utf-8", ".css":"text/css; charset=utf-8",
  ".js":"text/javascript; charset=utf-8", ".webp":"image/webp",
  ".png":"image/png", ".svg":"image/svg+xml", ".ico":"image/x-icon"
};

// Map only files emitted by our frontend build. Never resolve request paths on disk.
export function serveCommunity(app:FastifyInstance) {
  const root=fileURLToPath(new URL("../../web/dist/",import.meta.url));
  const files=new Map<string,{type:string,bytes:Buffer}>();
  function collect(dir:string) {
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,entry.name);
      if(entry.isDirectory()) collect(path);
      const type=mime[extname(path)];
      if(entry.isFile() && type) files.set("/"+relative(root,path).split(sep).join("/"),{type,bytes:readFileSync(path)});
    }
  }
  collect(root);
  if(!files.has("/index.html")) throw new Error("Build the client first");
  app.get("/",async (_request,reply)=>reply.header("Cache-Control","no-store").type(mime[".html"]!).send(files.get("/index.html")!.bytes));
  app.get("/assets/*",async(request,reply)=>{
    const path=request.url.split("?")[0]!;
    const item=files.get(path);
    if(!item) return reply.code(404).send();
    return reply.type(item.type).header("X-Content-Type-Options","nosniff").send(item.bytes);
  });
}
