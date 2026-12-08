// Supabase Edge Function: invoice-scan
// Reads an uploaded supplier document (photo or PDF from the "invoices" storage bucket) with Claude and fills
// document type (tax invoice / delivery note / credit note), supplier name, date, total and document number.
// The supplier is matched to suppliers we already know — first by tax id (ח.פ / ע.מ), then by a normalized
// name — so the same supplier is always grouped under one name.
//
// POST { invoiceId }         — admin with the "invoices" permission
// POST { action: "health" }  — tells whether the AI key is configured (no auth needed, returns no secrets)
// POST { action: "rescan_own" } — cron secret only: re-scans documents where our own store was saved as the supplier
// POST { action: "rescan_failed", limit? } — cron secret only: re-scans documents whose scan failed on an AI/system
//                                           error (e.g. API credit ran out); "supplier not found" ones are left alone
// POST { action: "email_intake", messageId, from, subject, attachments:[{name,mimeType,data(base64)}] }
//      — header x-intake-secret (Vault invoice_intake_secret). Sent by the Gmail Apps Script: each attachment is
//        stored and scanned; only tax invoices / tax invoice-receipts are kept, everything else is discarded.
//
// The system belongs to פלורנטין מרקט — it is always the CUSTOMER on these documents, never the supplier.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://nwetajywazzpxkdknqsf.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_5a-3ZAXHrNto4disNZxIUQ_VWX4Vj7w";
const SECRET_KEY = Deno.env.get("SB_SECRET_KEY")!;
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY");
const MODELS = ["claude-sonnet-5", "claude-sonnet-4-5"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret, x-intake-secret",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// "אולגודס בע\"מ", "אולגודס בעמ", "Olgoods Ltd." → same key
function normName(s: string) {
  return String(s || "")
    .toLowerCase()
    .replace(/["'״׳`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/(בעמ|ltd|limited|inc)$/u, "");
}
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
// document number key: letters/digits only, no leading zeros ("INV-00123" = "inv123")
const numKey = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/^0+/, "");

// our own business — the customer on every document
const OWN_NAME = "פלורנטין מרקט בע\"מ";
const OWN_TAX_IDS = ["514706480"];
const isOwn = (name: unknown, taxId?: unknown) =>
  (taxId && OWN_TAX_IDS.includes(digits(taxId))) || /פלורנטי|florentin/i.test(String(name || ""));

async function askClaude(content: unknown[]) {
  let lastErr = "";
  for (const model of MODELS) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": ANTHROPIC_KEY!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 800, messages: [{ role: "user", content }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return body?.content?.find((c: any) => c.type === "text")?.text || "";
    lastErr = `${res.status} ${JSON.stringify(body).slice(0, 300)}`;
    if (res.status !== 404 && res.status !== 400) break; // only fall back when the model isn't available
  }
  throw new Error(`AI ${lastErr}`);
}

async function scanInvoice(admin: any, inv: any) {
  // ── file ──
  const { data: file, error: dlErr } = await admin.storage.from("invoices").download(inv.file_path);
  if (dlErr || !file) throw new Error("download failed");
  const b64 = toBase64(await file.arrayBuffer());
  const mime = inv.mime_type || file.type || "image/jpeg";
  const doc = mime === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }
    : { type: "image", source: { type: "base64", media_type: mime.startsWith("image/") ? mime : "image/jpeg", data: b64 } };

  // known suppliers so the same company always lands under one name (never our own store)
  const { data: knownRaw } = await admin.from("invoices").select("supplier_name, supplier_tax_id").not("supplier_name", "is", null).neq("id", inv.id).limit(3000);
  const known = (knownRaw || []).filter((k: any) => !isOwn(k.supplier_name, k.supplier_tax_id));
  const suppliers = [...new Set(known.map((k: any) => k.supplier_name).filter(Boolean))].slice(0, 300) as string[];

  const prompt =
    `This is a scanned supplier document (Israel, usually Hebrew) received by our store "${OWN_NAME}" (ח.פ ${OWN_TAX_IDS[0]}). ` +
    `Our store is ALWAYS the customer/recipient (לכבוד / לקוח / שם הלקוח / נמען). Extract and answer ONLY with JSON:\n` +
    `{"doc_type": "invoice"|"delivery_note"|"credit_note", "doc_kind": "tax_invoice"|"tax_invoice_receipt"|"receipt"|"credit_note"|"delivery_note"|"quote"|"other", "supplier_name": string|null, "invoice_date": "YYYY-MM-DD"|null, "total_amount": number|null, "invoice_number": string|null, "supplier_tax_id": string|null, "allocation_number": string|null}\n` +
    `- doc_kind: the exact document title — "tax_invoice" (חשבונית מס), "tax_invoice_receipt" (חשבונית מס/קבלה, חשבונית מס קבלה), ` +
    `"receipt" (קבלה only, no tax invoice), "credit_note" (חשבונית זיכוי / תעודת זיכוי), "delivery_note" (תעודת משלוח), ` +
    `"quote" (הצעת מחיר, חשבון עסקה, דרישת תשלום, הזמנה, proforma), "other" (anything that is not a supplier document).\n` +
    `- allocation_number: the Israel Tax Authority allocation number (מספר הקצאה / מס' הקצאה / מספר אישור הקצאה), digits only, null if none is printed.\n` +
    `- doc_type: "delivery_note" if the document is a delivery note (תעודת משלוח / ת. משלוח / תעודת אספקה). ` +
    `"credit_note" for a credit / return document (חשבונית זיכוי, תעודת זיכוי, זיכוי, תעודת החזרה, החזרת סחורה, חזרות). ` +
    `"invoice" for a tax invoice, tax invoice/receipt or receipt (חשבונית מס, חשבונית מס/קבלה, קבלה, חשבונית עסקה).\n` +
    `- supplier_name: the business that ISSUED the document — usually its name/logo at the top, next to its own ח.פ/ע.מ, address and phone. ` +
    `NEVER return our store (פלורנטין מרקט, in any spelling) as supplier_name, even if it is printed prominently. Short common name, in the language printed.\n` +
    `- supplier_tax_id: the ISSUER's company/dealer number (ח.פ / ע.מ / עוסק מורשה), digits only — never ${OWN_TAX_IDS[0]} or any number printed in the customer section.\n` +
    `- invoice_date: the document date. Dates are day/month/year.\n` +
    `- invoice_number: the document number.\n` +
    `- total_amount: final total including VAT as a POSITIVE number, even on a credit note (null if the document has no prices).\n` +
    (suppliers.length
      ? `- If the supplier is one of these known suppliers, return EXACTLY that spelling: ${JSON.stringify(suppliers)}\n`
      : "");

  const ask = async (extra = "") => {
    const text = await askClaude([doc, { type: "text", text: prompt + extra }]);
    const m = text.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : {};
  };
  let out = await ask();
  let ownHit = isOwn(out.supplier_name, out.supplier_tax_id);
  if (ownHit) {
    // the model picked the customer — ask once more, explicitly
    out = await ask(`\nIMPORTANT: "${out.supplier_name}" / ${out.supplier_tax_id} is OUR store (the customer). Find the OTHER business that issued this document. If you truly cannot find it, return null for supplier_name and supplier_tax_id.\n`);
    ownHit = isOwn(out.supplier_name, out.supplier_tax_id);
  }
  if (ownHit) { out.supplier_name = null; out.supplier_tax_id = null; }
  else if (out.supplier_tax_id && OWN_TAX_IDS.includes(digits(out.supplier_tax_id))) out.supplier_tax_id = null;

  const date = /^\d{4}-\d{2}-\d{2}$/.test(out.invoice_date || "") ? out.invoice_date : null;

  // canonical supplier: same tax id → that supplier's existing name; else same normalized name
  const taxId = digits(out.supplier_tax_id).slice(0, 20) || null;
  const keepOld = !isOwn(inv.supplier_name, inv.supplier_tax_id);
  let supplierName = out.supplier_name ? String(out.supplier_name).trim().slice(0, 120) : (keepOld ? inv.supplier_name : null);
  const byTax = taxId ? known.filter((k: any) => digits(k.supplier_tax_id) === taxId) : [];
  if (byTax.length) {
    const counts: Record<string, number> = {};
    for (const k of byTax) counts[k.supplier_name] = (counts[k.supplier_name] || 0) + 1;
    supplierName = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  } else if (supplierName) {
    const hit = suppliers.find((n) => normName(n) === normName(supplierName));
    if (hit) supplierName = hit;
  }
  const patch: Record<string, unknown> = {
    status: supplierName ? "done" : "failed",
    scan_error: supplierName ? null : "לא זוהה ספק — יש להזין ידנית",
    doc_type: ["delivery_note", "credit_note"].includes(out.doc_type) ? out.doc_type : "invoice",
    supplier_name: supplierName,
    invoice_date: date || inv.invoice_date,
    month: (date || inv.invoice_date || inv.created_at.slice(0, 10)).slice(0, 7),
    total_amount: typeof out.total_amount === "number" ? Math.abs(out.total_amount) : inv.total_amount,
    invoice_number: out.invoice_number ? String(out.invoice_number).slice(0, 60) : inv.invoice_number,
    supplier_tax_id: taxId || (keepOld ? inv.supplier_tax_id : null),
    allocation_number: digits(out.allocation_number).slice(0, 20) || inv.allocation_number || null,
    ocr_raw: out,
  };

  // duplicate guard: same supplier tax id + same document number + same type = the same document
  patch.duplicate_of = null;
  const dupTax = digits(patch.supplier_tax_id);
  const dupNum = numKey(patch.invoice_number);
  if (dupTax && dupNum) {
    const { data: same } = await admin.from("invoices")
      .select("id, supplier_tax_id, invoice_number, duplicate_of, created_at")
      .eq("doc_type", patch.doc_type).neq("id", inv.id).not("invoice_number", "is", null)
      .order("created_at", { ascending: true }).limit(5000);
    const orig = (same || []).find((r: any) => !r.duplicate_of && digits(r.supplier_tax_id) === dupTax && numKey(r.invoice_number) === dupNum);
    if (orig && !inv.duplicate_ok) patch.duplicate_of = orig.id; // duplicate_ok = a manager confirmed it is not a duplicate
  }

  const { data: saved, error: upErr } = await admin.from("invoices").update(patch).eq("id", inv.id).select().single();
  if (upErr) throw upErr;
  return saved;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const body = await req.json().catch(() => ({}));
  if (body.action === "health") return json({ configured: !!ANTHROPIC_KEY });

  const admin = createClient(SUPABASE_URL, SECRET_KEY);

  // one-off cleanup: re-scan documents where our own store was saved as the supplier (cron secret only)
  if (body.action === "rescan_own") {
    const secret = req.headers.get("x-cron-secret");
    const { data: ok } = secret ? await admin.rpc("check_cron_secret", { p_secret: secret }) : { data: false };
    if (ok !== true) return json({ error: "Unauthorized" }, 401);
    const { data: rows } = await admin.from("invoices").select("*").not("file_path", "is", null);
    const bad = (rows || []).filter((r: any) => isOwn(r.supplier_name, r.supplier_tax_id)).slice(0, Number(body.limit) || 3);
    const results = [];
    for (const r of bad) {
      try {
        const s = await scanInvoice(admin, r);
        results.push({ id: r.id, supplier: s.supplier_name, tax: s.supplier_tax_id, status: s.status });
      } catch (e) {
        results.push({ id: r.id, error: String(e).slice(0, 200) });
      }
    }
    return json({ ok: true, count: bad.length, results });
  }

  // re-scan documents that failed because of an AI/system error (cron secret only)
  if (body.action === "rescan_failed") {
    const secret = req.headers.get("x-cron-secret");
    const { data: ok } = secret ? await admin.rpc("check_cron_secret", { p_secret: secret }) : { data: false };
    if (ok !== true) return json({ error: "Unauthorized" }, 401);
    const { data: rows } = await admin.from("invoices").select("*").eq("status", "failed")
      .not("file_path", "is", null).like("scan_error", "Error:%").order("created_at").limit(Number(body.limit) || 5);
    const results = [];
    for (const r of rows || []) {
      try {
        const s = await scanInvoice(admin, r);
        if (r.source === "email" && !["tax_invoice", "tax_invoice_receipt"].includes(s?.ocr_raw?.doc_kind)) {
          // came from the mailbox but is not a tax invoice — discard, like email_intake does
          await admin.from("invoices").delete().eq("id", r.id);
          await admin.storage.from("invoices").remove([r.file_path]);
          results.push({ id: r.id, skipped: `not a tax invoice (${s?.ocr_raw?.doc_kind || "unknown"})` });
          continue;
        }
        results.push({ id: r.id, supplier: s.supplier_name, status: s.status });
      } catch (e) {
        await admin.from("invoices").update({ scan_error: String(e).slice(0, 300) }).eq("id", r.id);
        results.push({ id: r.id, error: String(e).slice(0, 200) });
      }
    }
    return json({ ok: true, count: (rows || []).length, results });
  }

  // documents forwarded by the Gmail Apps Script (secret header). Keeps only tax invoices / tax invoice-receipts.
  if (body.action === "email_intake") {
    const secret = req.headers.get("x-intake-secret");
    const { data: ok } = secret ? await admin.rpc("check_intake_secret", { p_secret: secret }) : { data: false };
    if (ok !== true) return json({ error: "Unauthorized" }, 401);
    if (!ANTHROPIC_KEY) return json({ error: "AI not configured" }, 503);
    const KEEP = ["tax_invoice", "tax_invoice_receipt"];
    const messageId = String(body.messageId || "").slice(0, 200);
    const from = String(body.from || "").slice(0, 200);
    const subject = String(body.subject || "").slice(0, 300);
    if (!messageId) return json({ error: "messageId required" }, 400);
    const results: unknown[] = [];
    for (const att of (Array.isArray(body.attachments) ? body.attachments : []).slice(0, 10)) {
      const name = String(att?.name || "file").slice(0, 150);
      let mime = String(att?.mimeType || "").toLowerCase();
      if (!mime && /\.pdf$/i.test(name)) mime = "application/pdf";
      if (mime !== "application/pdf" && !mime.startsWith("image/")) { results.push({ name, skipped: "not a document" }); continue; }
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(String(att.data || "")), (c) => c.charCodeAt(0)); } catch { results.push({ name, skipped: "bad data" }); continue; }
      if (bytes.length > 12 * 1024 * 1024) { results.push({ name, skipped: "too large" }); continue; }
      if (mime.startsWith("image/") && bytes.length < 25 * 1024) { results.push({ name, skipped: "small image (logo/signature)" }); continue; }
      const { data: seen } = await admin.from("invoices").select("id").eq("email_message_id", messageId).eq("file_name", name).maybeSingle();
      if (seen) { results.push({ name, skipped: "already received" }); continue; }

      const ext = mime === "application/pdf" ? "pdf" : (mime.split("/")[1] || "jpg").replace("jpeg", "jpg");
      const now = new Date();
      const path = `email/${now.toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await admin.storage.from("invoices").upload(path, bytes, { contentType: mime });
      if (upErr) { results.push({ name, error: "upload failed" }); continue; }
      const { data: inv, error: insErr } = await admin.from("invoices").insert({
        file_path: path, file_name: name, mime_type: mime, status: "processing", source: "email",
        email_from: from, email_subject: subject, email_message_id: messageId,
        uploaded_by_name: "מייל", month: now.toISOString().slice(0, 7),
      }).select().single();
      if (insErr || !inv) { await admin.storage.from("invoices").remove([path]); results.push({ name, error: "insert failed" }); continue; }
      try {
        const saved = await scanInvoice(admin, inv);
        const kind = saved?.ocr_raw?.doc_kind;
        if (!KEEP.includes(kind)) {
          // not a tax invoice — discard the row and the file
          await admin.from("invoices").delete().eq("id", inv.id);
          await admin.storage.from("invoices").remove([path]);
          results.push({ name, skipped: `not a tax invoice (${kind || "unknown"})` });
        } else if (saved?.duplicate_of) {
          // the same document is already in the system (photographed / received earlier) — don't keep a second copy
          await admin.from("invoices").delete().eq("id", inv.id);
          await admin.storage.from("invoices").remove([path]);
          results.push({ name, skipped: "already in the system (duplicate)", of: saved.duplicate_of });
        } else {
          results.push({ name, id: inv.id, kept: kind, supplier: saved.supplier_name, total: saved.total_amount });
        }
      } catch (e) {
        // keep it (marked failed) so nothing is lost — e.g. AI credit ran out; rescan_failed picks it up later
        await admin.from("invoices").update({ status: "failed", scan_error: String(e).slice(0, 300) }).eq("id", inv.id);
        results.push({ name, id: inv.id, error: String(e).slice(0, 200) });
      }
    }
    return json({ ok: true, results });
  }

  let invoiceId: string | null = null;
  try {
    // ── caller: manager with the invoices permission ──
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const caller = createClient(SUPABASE_URL, PUBLISHABLE_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: u } = await caller.auth.getUser();
    if (!u?.user) return json({ error: "Invalid session" }, 401);
    const { data: allowed } = await caller.rpc("has_perm", { p: "invoices" });
    const { data: isAdmin } = await caller.rpc("is_admin");
    if (allowed !== true || isAdmin !== true) return json({ error: "אין לך הרשאה לחשבוניות" }, 403);

    invoiceId = String(body.invoiceId || "");
    const { data: inv } = await admin.from("invoices").select("*").eq("id", invoiceId).single();
    if (!inv) return json({ error: "החשבונית לא נמצאה" }, 404);
    if (!ANTHROPIC_KEY) {
      await admin.from("invoices").update({ status: "failed", scan_error: "AI not configured" }).eq("id", inv.id);
      return json({ error: "סריקה אוטומטית לא מוגדרת — אפשר להזין את הפרטים ידנית" }, 503);
    }

    const saved = await scanInvoice(admin, inv);
    return json({ ok: true, invoice: saved });
  } catch (err) {
    if (invoiceId) await admin.from("invoices").update({ status: "failed", scan_error: String(err).slice(0, 300) }).eq("id", invoiceId);
    return json({ error: "הסריקה נכשלה — אפשר להזין את הפרטים ידנית" }, 500);
  }
});
