/**
 * WorkManager — סורק חשבוניות מ-Gmail (Google Apps Script)
 *
 * רץ בתוך חשבון ה-Gmail של העסק. כל 10 דקות מחפש מיילים חדשים עם PDF/תמונה שמזכירים "חשבונית",
 * שולח רק את הקבצים המצורפים למערכת, והמערכת שומרת רק חשבונית מס / חשבונית מס-קבלה.
 * מיילים שטופלו מקבלים את התווית "WM-נסרק".
 *
 * התקנה: script.google.com → פרויקט חדש → להדביק את הקובץ → לבחור את הפונקציה setup → Run → לאשר הרשאות.
 */

const CONFIG = {
  ENDPOINT: 'https://nwetajywazzpxkdknqsf.supabase.co/functions/v1/invoice-scan',
  SECRET: '__INTAKE_SECRET__',            // סוד הקליטה — לא לשתף
  LABEL: 'WM-נסרק',
  // מה נחשב "מייל של חשבונית" (חיפוש Gmail רגיל — אפשר להרחיב/לצמצם)
  KEYWORDS: '(חשבונית OR "חשבונית מס" OR invoice OR קבלה)',
  MAX_MESSAGES_PER_RUN: 25,
  MAX_ATTACHMENT_MB: 10,
};

/** הפעלה ראשונה: יוצר תווית, מגדיר שהסריקה מתחילה מהיום, ויוצר הפעלה אוטומטית כל 10 דקות. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('START_DATE')) {
    props.setProperty('START_DATE', Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy/MM/dd'));
  }
  getLabel_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'scanInvoices').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('scanInvoices').timeBased().everyMinutes(10).create();
  scanInvoices();
}

/** הסריקה עצמה (מופעלת אוטומטית). */
function scanInvoices() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const start = props.getProperty('START_DATE') || Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyy/MM/dd');
    const done = JSON.parse(props.getProperty('DONE') || '{}'); // messageId -> timestamp
    const label = getLabel_();
    const query = 'has:attachment after:' + start + ' newer_than:7d ' + CONFIG.KEYWORDS + ' -in:sent -in:drafts -in:chats';
    const threads = GmailApp.search(query, 0, 50);
    let handled = 0;

    for (const thread of threads) {
      let threadOk = true;
      for (const msg of thread.getMessages()) {
        if (handled >= CONFIG.MAX_MESSAGES_PER_RUN) break;
        const id = msg.getId();
        if (done[id]) continue;
        if (msg.isInTrash() || msg.isDraft()) { done[id] = Date.now(); continue; }

        const files = msg.getAttachments({ includeInlineImages: false, includeAttachments: true })
          .filter(a => {
            const t = (a.getContentType() || '').toLowerCase();
            const isDoc = t === 'application/pdf' || t.startsWith('image/') || /\.pdf$/i.test(a.getName());
            return isDoc && a.getSize() <= CONFIG.MAX_ATTACHMENT_MB * 1024 * 1024;
          })
          .slice(0, 10)
          .map(a => ({ name: a.getName(), mimeType: a.getContentType(), data: Utilities.base64Encode(a.getBytes()) }));

        if (!files.length) { done[id] = Date.now(); continue; }

        const res = UrlFetchApp.fetch(CONFIG.ENDPOINT, {
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-intake-secret': CONFIG.SECRET },
          payload: JSON.stringify({ action: 'email_intake', messageId: 'gmail:' + id, from: msg.getFrom(), subject: msg.getSubject(), attachments: files }),
          muteHttpExceptions: true,
        });
        const code = res.getResponseCode();
        if (code === 200) {
          done[id] = Date.now();
          handled++;
          console.log('נשלח: ' + msg.getSubject() + ' → ' + res.getContentText().slice(0, 300));
        } else {
          threadOk = false; // ננסה שוב בהרצה הבאה
          console.warn('שגיאה ' + code + ' עבור "' + msg.getSubject() + '": ' + res.getContentText().slice(0, 300));
        }
      }
      if (threadOk) thread.addLabel(label);
      if (handled >= CONFIG.MAX_MESSAGES_PER_RUN) break;
    }

    // לשמור רק 30 ימים אחרונים של מזהים
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    Object.keys(done).forEach(k => { if (done[k] < cutoff) delete done[k]; });
    props.setProperty('DONE', JSON.stringify(done));
  } finally {
    lock.releaseLock();
  }
}

/** עצירה: מוחק את ההפעלה האוטומטית. */
function stop() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'scanInvoices').forEach(t => ScriptApp.deleteTrigger(t));
}

function getLabel_() {
  return GmailApp.getUserLabelByName(CONFIG.LABEL) || GmailApp.createLabel(CONFIG.LABEL);
}
