// usage: node rdp_eval.js <port> <addonNameSubstr> <jsExpression>
const net = require("net")
const [port, addonName, expr] = process.argv.slice(2)
const sock = net.connect(+port, "127.0.0.1")
let buf = Buffer.alloc(0), waiters = [], events = []
sock.on("data", d => { buf = Buffer.concat([buf, d]); parse() })
function parse() {
  for (;;) {
    const i = buf.indexOf(":"); if (i < 0) return
    const len = +buf.slice(0, i).toString(); if (buf.length < i + 1 + len) return
    const msg = JSON.parse(buf.slice(i + 1, i + 1 + len).toString()); buf = buf.slice(i + 1 + len); if (process.env.V) console.error("<", JSON.stringify(msg).slice(0, 300))
    const w = waiters.findIndex(w => w.pred(msg))
    if (w >= 0) waiters.splice(w, 1)[0].f(msg); else events.push(msg)
  }
}
const wait = (pred, ms = 15000) => new Promise((f, r) => {
  const e = events.findIndex(pred); if (e >= 0) return f(events.splice(e, 1)[0])
  const t = setTimeout(() => r(new Error("timeout")), ms)
  waiters.push({pred, f: m => { clearTimeout(t); f(m) }})
})
const send = m => { const s = JSON.stringify(m); sock.write(Buffer.byteLength(s) + ":" + s) }
const req = async (to, type, extra = {}) => { send({to, type, ...extra}); return wait(m => m.from == to && !m.type || (m.from == to && m.error)) }
;(async () => {
  await wait(m => m.applicationType || m.from == "root")
  if (process.env.PARENT) {
    const proc = await req("root", "getProcess", {id: 0})
    const t = await req(proc.processDescriptor.actor, "getTarget")
    return evaluate(t.process.consoleActor)
  }
  const addons = await req("root", "listAddons")
  const a = addons.addons.find(a => a.name.includes(addonName))
  if (!a) throw new Error("addon not found: " + addons.addons.map(a => a.name))
  const w = await req(a.actor, "getWatcher")
  send({to: w.actor, type: "watchTargets", targetType: "frame"})
  await new Promise(f => setTimeout(f, 2000))
  const forms = events.filter(m => m.type == "target-available-form").map(m => m.target)
  console.error("targets:", forms.map(t => t.url).join(" | "))
  const re = new RegExp(process.env.TARGET || "_generated_background_page")
  let target = forms.find(t => re.test(t.url || ""))
  if (!target && process.env.RELOAD) {
    await req(a.actor, "reload").catch(() => {})
    target = await wait(m => m.type == "target-available-form" && re.test(m.target.url), 10000).then(m => m.target)
  }
  if (!target) throw new Error("no target matching " + re)
  await evaluate(target.consoleActor)
})().catch(e => { console.error("ERR", e.message); process.exit(1) })
async function evaluate(con) {
  const code = `globalThis.__r=undefined;(async()=>{try{globalThis.__r=JSON.stringify(await (${expr}))}catch(e){globalThis.__r="ERR "+e}})()`
  await req(con, "evaluateJSAsync", {text: code})
  for (let i = 0; i < 40; i++) {
    await new Promise(f => setTimeout(f, 300))
    send({to: con, type: "evaluateJSAsync", text: "globalThis.__r"})
    const ev = await wait(m => m.type == "evaluationResult" && m.from == con && m.input == "globalThis.__r")
    const r = ev.result
    if (r && r.type != "undefined") { console.log(typeof r == "object" && r.type == "longString" ? "(longString) " + r.initial : r); process.exit(0) }
  }
  console.log("no result"); process.exit(1)
}
