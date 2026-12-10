import React, { createContext, useContext, useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { shiftOverlapMessage, setPayRules } from '../utils/helpers'
import { t, setLang, storedLang } from '../i18n'
import { setAvatarDirectory } from '../components/ui'

// shrink a photo to a square-ish JPEG (max side `max` px) before upload
async function resizeImage(file, max) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file) })
  const k = Math.min(1, max / Math.max(img.width, img.height))
  const c = document.createElement('canvas')
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  URL.revokeObjectURL(img.src)
  return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85))
}

const AppContext = createContext(null)

// Current GPS position (asks the browser for permission the first time)
export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('geo:unsupported'))
    navigator.geolocation.getCurrentPosition(resolve, err => reject(new Error(err.code === 1 ? 'geo:denied' : 'geo:unavailable')), {
      enableHighAccuracy: true, timeout: 15000, maximumAge: 20000,
    })
  })
}

// Friendly Hebrew message for clock-in/out failures
export function clockErrorMessage(e) {
  const m = String(e?.message || '')
  if (m.includes('geo:denied')) return t('כדי להירשם למשמרת צריך לאשר גישה למיקום. בהגדרות הדפדפן אפשר את המיקום לאתר ונסה שוב.')
  if (m.includes('geo:')) return t('לא הצלחנו לקבל את המיקום שלך. ודא שה-GPS דלוק ונסה שוב.')
  if (m.includes('location required')) return t('נדרש מיקום כדי להירשם למשמרת. רענן את הדף ונסה שוב.')
  const far = m.match(/too far:(\d+)/)
  if (far) {
    const dist = Number(far[1]) >= 1000 ? t('{km} ק"מ', { km: (Number(far[1]) / 1000).toFixed(1) }) : t('{m} מטר', { m: far[1] })
    return t('אתה נמצא כ-{dist} מהחנות. אפשר להירשם למשמרת רק מהחנות.', { dist })
  }
  if (m.includes('shift overlap')) return shiftOverlapMessage(e)
  if (m.includes('no open shift')) return t('אין משמרת פתוחה.')
  if (m.includes('user blocked')) return t('המשתמש חסום. נא לפנות למנהל')
  if (m.includes('system locked')) return t('המערכת סגורה זמנית. נא לפנות למנהל')
  return t('הפעולה נכשלה, נסה שוב')
}

export const LOCKED_MSG = 'המערכת סגורה זמנית. נא לפנות למנהל'
export const BLOCKED_MSG = 'המשתמש חסום. נא לפנות למנהל'

export function AppProvider({ children }) {
  const [employees, setEmployees] = useState([])
  const [shifts, setShifts] = useState([])
  const [bonuses, setBonuses] = useState([])
  const [weeklySchedule, setWeeklySchedule] = useState([])
  const [dayNotes, setDayNotes] = useState([])
  const [advances, setAdvances] = useState([]) // salary advances (מפרעות)
  const [payRules, setPayRulesState] = useState({ threshold: 40, premium: 2 })
  const [systemLocked, setSystemLocked] = useState(false) // super admin's kill switch
  const [managers, setManagers] = useState([]) // every manager except the super admin
  const [directory, setDirectory] = useState([]) // employees' view of the staff contacts (name, phone, photo)
  const hourlyManagers = managers.filter(m => m.tracks_hours) // managers who report hours like employees
  const isManager = id => !!id && managers.some(m => m.id === id)
  const [notifications, setNotifications] = useState([])
  const [currentUser, setCurrentUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [authNotice, setAuthNotice] = useState('') // shown on the login screen (e.g. blocked user)

  const currentRole = currentUser?.role || null
  // manager permissions: the super admin can do everything; other managers only what they were granted
  const isSuperAdmin = currentUser?.role === 'admin' && !!currentUser?.is_super_admin
  const isHourlyManager = currentUser?.role === 'admin' && !!currentUser?.tracks_hours
  // a manager never approves their own shift — only the super admin does
  const canResolveShift = s => can('shifts') && (isSuperAdmin || s.employee_id !== currentUser?.id)
  const can = perm => currentUser?.role === 'admin' && (isSuperAdmin || (currentUser?.permissions || []).includes(perm))
  const currentUserEmail = currentUser?.email || null
  const unreadCount = notifications.filter(n => !n.read).length

  useEffect(() => {
    // On the set-password page the user finishes setting a password first; the page
    // then reloads the app, so don't switch to the logged-in layout in the middle of it.
    const onSetPassword = () => window.location.pathname.startsWith('/set-password')
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session && !onSetPassword()) loadUserProfile(session.user)
      else setLoading(false)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session && onSetPassword()) { setLoading(false); return }
      if (session) loadUserProfile(session.user)
      else { setCurrentUser(null); setLoading(false) }
    })
    return () => subscription.unsubscribe()
  }, [])

  // signed-in users are sent out within a minute of the system being locked
  useEffect(() => {
    if (!currentUser || currentUser.is_super_admin) return
    const check = async () => {
      const { data: locked } = await supabase.rpc('system_locked')
      if (locked) {
        await supabase.auth.signOut()
        setCurrentUser(null)
        setAuthNotice(LOCKED_MSG)
      }
    }
    const timer = setInterval(check, 60000)
    const onVisible = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [currentUser?.id])

  async function setSystemLock(locked, code) {
    const { data, error } = await supabase.rpc('set_system_lock', { p_locked: locked, p_code: code })
    if (error) throw new Error(error.message.includes('bad code') ? 'קוד האישור שגוי' : 'הפעולה נכשלה')
    setSystemLocked(!!data)
    return !!data
  }

  async function loadUserProfile(authUser) {
    const { data } = await supabase.from('profiles').select('*').eq('id', authUser.id).single()
    // inactive employees are locked out (also catches a session that was open when they were deactivated)
    if (data && !data.is_super_admin && data.status !== 'active') {
      await supabase.auth.signOut()
      setCurrentUser(null)
      setAuthNotice(BLOCKED_MSG)
      setLoading(false)
      return
    }
    // system-wide lock: everyone but the super admin is sent out
    const { data: locked } = await supabase.rpc('system_locked')
    if (locked && !data?.is_super_admin) {
      await supabase.auth.signOut()
      setCurrentUser(null)
      setAuthNotice(LOCKED_MSG)
      setLoading(false)
      return
    }
    setSystemLocked(!!locked)
    if (data) {
      applyUserLanguage(data)
      setCurrentUser({ ...data, name: data.full_name })
      await logActivity(authUser.id, data.full_name, authUser.email, 'התחברות', 'התחבר למערכת')
      await loadAllData(data.role, authUser.id)
      // notifications load from the polling effect below
    }
    setLoading(false)
  }

  // Employees choose their own language (saved on their profile, so it follows them to any device).
  // Managers always see Hebrew — the management screens are Hebrew-only.
  function applyUserLanguage(profile) {
    if (profile.role === 'admin') { setLang('he', { remember: false }); return }
    if (profile.language) { setLang(profile.language); return }
    const picked = storedLang() // chosen on the login screen before the first sign-in
    setLang(picked)
    if (picked !== 'he') supabase.rpc('set_my_language', { p_lang: picked }).then(() => {}, () => {})
  }

  async function setMyLanguage(code) {
    setLang(code)
    if (!currentUser) return
    setCurrentUser(u => (u ? { ...u, language: code } : u))
    const { error } = await supabase.rpc('set_my_language', { p_lang: code })
    if (error) console.warn('language not saved to profile', error.message)
  }

  async function loadNotifications(userId) {
    const { data } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(30)
    if (data) setNotifications(data)
    return data
  }

  // newest schedule-related notification — when it changes, the schedule was updated
  const scheduleStamp = list => (list || []).filter(n => n.kind?.startsWith('schedule')).map(n => `${n.id}@${n.created_at}`)[0] || ''
  const [scheduleVersion, setScheduleVersion] = useState(0)
  const lastScheduleStamp = React.useRef(null)

  async function reloadScheduleData(role, userId) {
    const [wkly, notes] = await Promise.all([
      fetchAll(() => {
        let q = supabase.from('weekly_schedule').select('*, profiles(full_name, color)').order('week_start')
        if (role !== 'admin') q = q.eq('employee_id', userId)
        return q
      }),
      fetchAll(() => supabase.from('day_notes').select('*')),
    ])
    if (wkly.data) setWeeklySchedule(wkly.data)
    if (notes.data) setDayNotes(notes.data)
  }

  // keep the bell fresh (every 45s and when the tab comes back); employees also get the schedule reloaded on updates
  useEffect(() => {
    if (!currentUser) return
    lastScheduleStamp.current = null
    const tick = async () => {
      const list = await loadNotifications(currentUser.id)
      if (!list) return
      const stamp = scheduleStamp(list)
      if (lastScheduleStamp.current !== null && stamp !== lastScheduleStamp.current && currentUser.role !== 'admin') {
        await reloadScheduleData(currentUser.role, currentUser.id)
        setScheduleVersion(v => v + 1)
      }
      lastScheduleStamp.current = stamp
    }
    tick()
    const timer = setInterval(tick, 45000)
    const onVisible = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [currentUser?.id])

  async function addNotification(userId, title, message, type = 'info') {
    const { data, error } = await supabase
      .from('notifications')
      .insert({ user_id: userId, title, message, type })
      .select().single()
    if (!error && data) setNotifications(prev => [data, ...prev])
  }

  // Employees can't list admins (RLS), so notifying admins goes through a server function
  async function notifyAdmins(title, message, type = 'info') {
    const { error } = await supabase.rpc('notify_admins', { p_title: title, p_message: message, p_type: type })
    if (error) console.warn('notify_admins failed', error)
  }

  async function markNotificationRead(id) {
    const { error } = await supabase.from('notifications').update({ read: true }).eq('id', id)
    if (!error) setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n))
  }

  async function markAllNotificationsRead() {
    const unreadIds = notifications.filter(n => !n.read).map(n => n.id)
    if (unreadIds.length === 0) return
    await supabase.from('notifications').update({ read: true }).in('id', unreadIds)
    setNotifications(prev => prev.map(n => ({ ...n, read: true })))
  }

  async function logActivity(userId, userName, userEmail, action, details) {
    try {
      await supabase.from('activity_logs').insert({
        user_id: userId,
        user_name: userName,
        user_email: userEmail,
        action,
        details,
      })
    } catch (e) {}
  }

  async function loadPayRules() {
    const [{ data: st }, { data: hol }] = await Promise.all([
      supabase.from('store_settings').select('wage_threshold, premium_per_hour').eq('id', 1).maybeSingle(),
      supabase.from('holidays').select('date, name').order('date'),
    ])
    const rules = { threshold: Number(st?.wage_threshold) || 40, premium: Number(st?.premium_per_hour) || 2, holidays: (hol || []).map(h => h.date) }
    setPayRules(rules)
    setPayRulesState({ ...rules, holidayList: hol || [] })
  }

  async function setWageThreshold(value, code) {
    const { error } = await supabase.rpc('set_wage_threshold', { p_value: value, p_code: code })
    if (error) throw new Error(error.message.includes('bad code') ? 'קוד האישור שגוי' : error.message.includes('bad value') ? 'סכום לא תקין' : 'השינוי נכשל')
    await loadPayRules()
  }

  async function loadAdvances() {
    const { data } = await fetchAll(() => supabase.from('advances').select('*').order('date', { ascending: false }))
    setAdvances(data || [])
  }

  // employee asks for an advance — waits for a manager with the reports permission
  async function requestAdvance({ date, amount, note }) {
    const { data, error } = await supabase.from('advances').insert({
      employee_id: currentUser.id, employee_name: currentUser.name, date, amount: Number(amount), note: note || '',
      status: 'pending', created_by: currentUser.id, created_by_name: currentUser.name,
    }).select().single()
    if (error) throw error
    setAdvances(prev => [data, ...prev])
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'בקשת מפרעה', `ביקש מפרעה ₪${amount} בתאריך ${date}`)
    await notifyAdmins('💵 בקשת מפרעה', `${currentUser.name} ביקש מפרעה של ₪${amount} (${date}) — ממתין לאישור בדף מפרעות`, 'info')
    return data
  }

  // manager adds an advance directly (approved immediately)
  async function addAdvance({ employee, date, amount, note }) {
    const { data, error } = await supabase.from('advances').insert({
      employee_id: employee.id, employee_name: employee.full_name, date, amount: Number(amount), note: note || '',
      status: 'approved', created_by: currentUser.id, created_by_name: currentUser.name,
      decided_by: currentUser.id, decided_by_name: currentUser.name, decided_at: new Date().toISOString(),
    }).select().single()
    if (error) throw error
    setAdvances(prev => [data, ...prev])
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הוספת מפרעה', `הוסיף מפרעה ₪${amount} ל${employee.full_name} (${date})`)
    return data
  }

  async function updateAdvance(id, patch) {
    const before = advances.find(a => a.id === id)
    const { data, error } = await supabase.from('advances').update(patch).eq('id', id).select().single()
    if (error) throw error
    setAdvances(prev => prev.map(a => (a.id === id ? data : a)))
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'עריכת מפרעה',
      `${data.employee_name}: ₪${before?.amount} (${before?.date}) ← ₪${data.amount} (${data.date})`)
    return data
  }

  async function deleteAdvance(id) {
    const a = advances.find(x => x.id === id)
    const { error } = await supabase.from('advances').delete().eq('id', id)
    if (error) throw error
    setAdvances(prev => prev.filter(x => x.id !== id))
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'מחיקת מפרעה', `${a?.employee_name} · ₪${a?.amount} · ${a?.date}`)
  }

  async function decideAdvance(id, status) {
    const { data, error } = await supabase.from('advances').update({
      status, decided_by: currentUser.id, decided_by_name: currentUser.name, decided_at: new Date().toISOString(),
    }).eq('id', id).select().single()
    if (error) throw error
    setAdvances(prev => prev.map(a => (a.id === id ? data : a)))
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, status === 'approved' ? 'אישור מפרעה' : 'דחיית מפרעה', `${data.employee_name} · ₪${data.amount} · ${data.date}`)
    return data
  }

  async function loadAllData(role, userId) {
    await Promise.all([loadPayRules(), loadAdvances()])
    if (role === 'admin') {
      const [emps, shfts, bnss, wkly, notes, mgrs] = await Promise.all([
        fetchAll(() => supabase.from('profiles').select('*').neq('role', 'admin')),
        fetchAll(() => supabase.from('shifts').select('*').order('date', { ascending: false })),
        fetchAll(() => supabase.from('bonuses').select('*').order('date', { ascending: false })),
        fetchAll(() => supabase.from('weekly_schedule').select('*, profiles(full_name, color)').order('week_start')),
        fetchAll(() => supabase.from('day_notes').select('*')),
        supabase.from('profiles').select('*').eq('role', 'admin').or('is_super_admin.is.null,is_super_admin.eq.false'),
      ])
      if (emps.data) setEmployees(emps.data)
      if (mgrs.data) setManagers(mgrs.data)
      if (shfts.data) setShifts(shfts.data)
      if (bnss.data) setBonuses(bnss.data)
      if (wkly.data) setWeeklySchedule(wkly.data)
      if (notes.data) setDayNotes(notes.data)
    } else {
      const [shfts, bnss, wkly, notes, profile] = await Promise.all([
        fetchAll(() => supabase.from('shifts').select('*').eq('employee_id', userId).order('date', { ascending: false })),
        fetchAll(() => supabase.from('bonuses').select('*').eq('employee_id', userId).order('date', { ascending: false })),
        fetchAll(() => supabase.from('weekly_schedule').select('*, profiles(full_name, color)').eq('employee_id', userId).order('week_start')),
        fetchAll(() => supabase.from('day_notes').select('*')),
        supabase.from('profiles').select('*').eq('id', userId).single(),
      ])
      if (shfts.data) setShifts(shfts.data)
      if (bnss.data) setBonuses(bnss.data)
      if (wkly.data) setWeeklySchedule(wkly.data)
      if (notes.data) setDayNotes(notes.data)
      if (profile.data) setEmployees([profile.data])
      const { data: dir } = await supabase.rpc('staff_directory')
      if (dir) setDirectory(dir.map(d => ({ ...d, isManager: d.is_manager, status: 'active' })))
    }
  }

  async function login(email, password) {
    setAuthNotice('')
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error
    const { data: profile } = await supabase.from('profiles').select('role, status, is_super_admin').eq('id', data.user.id).single()
    const { data: locked } = await supabase.rpc('system_locked')
    if (locked && !profile?.is_super_admin) {
      await supabase.auth.signOut()
      throw new Error(LOCKED_MSG)
    }
    if (profile && !profile.is_super_admin && profile.status !== 'active') {
      await supabase.auth.signOut()
      throw new Error(BLOCKED_MSG)
    }
    return data
  }

  async function logout() {
    if (currentUser) {
      await logActivity(currentUser.id, currentUser.name, currentUser.email, 'יציאה', 'יצא מהמערכת')
    }
    await supabase.auth.signOut()
    setLang(storedLang(), { remember: false }) // login screen: this device's last choice
    setCurrentUser(null)
    setEmployees([]); setShifts([]); setBonuses([]); setWeeklySchedule([]); setDayNotes([]); setNotifications([])
  }

  async function addEmployee(emp) {
    if (emp?.email) {
      emp = { ...emp, email: String(emp.email).normalize('NFKC').replace(/[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').toLowerCase() }
    }
    const { data: sessionData } = await supabase.auth.getSession()
    const accessToken = sessionData?.session?.access_token
    if (!accessToken) throw new Error('יש להתחבר מחדש למערכת')

    const res = await fetch('https://nwetajywazzpxkdknqsf.supabase.co/functions/v1/admin-create-employee', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`,
      },
      body: JSON.stringify(emp),
    })

    const result = await res.json()
    if (!res.ok) throw new Error(result.error || 'שגיאה ביצירת עובד')

    if (result.profile) {
      setEmployees(prev => [...prev, result.profile])
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הוספת עובד', `הוסיף עובד חדש: ${emp.full_name} (${emp.email})`)
    }
    return result
  }

  // ── staff photos ──
  // signed URLs for every known avatar_path, published to <Avatar> (by id and by name)
  useEffect(() => {
    const people = [...directory, ...employees, ...managers, ...(currentUser ? [currentUser] : [])]
    const withPhoto = people.filter(p => p.avatar_path)
    if (!withPhoto.length) { setAvatarDirectory({ byId: {}, byName: {} }); return }
    let cancelled = false
    ;(async () => {
      const paths = [...new Set(withPhoto.map(p => p.avatar_path))]
      const { data } = await supabase.storage.from('avatars').createSignedUrls(paths, 60 * 60 * 12)
      if (cancelled || !data) return
      const urlOf = Object.fromEntries(data.filter(d => d.signedUrl).map(d => [d.path, d.signedUrl]))
      const byId = {}, byName = {}
      for (const p of withPhoto) {
        const u = urlOf[p.avatar_path]
        if (!u) continue
        byId[p.id] = u
        if (p.full_name) byName[String(p.full_name).trim()] = u
      }
      setAvatarDirectory({ byId, byName })
    })()
    return () => { cancelled = true }
  }, [directory, employees, managers, currentUser])

  // resize to max 1200px JPEG (sharp enough to view full-screen), upload, and save on the profile (file = null removes the photo)
  async function setAvatar(personId, file) {
    const person = [...employees, ...managers, ...(currentUser ? [currentUser] : [])].find(p => p.id === personId)
    let path = null
    if (file) {
      const blob = await resizeImage(file, 1200)
      path = `${personId}/${Date.now()}.jpg`
      const { error: upErr } = await supabase.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', upsert: true })
      if (upErr) throw new Error(upErr.message?.includes('row-level') ? 'אין לך הרשאה לשנות תמונה' : 'העלאת התמונה נכשלה')
    }
    const { data, error } = await supabase.from('profiles').update({ avatar_path: path }).eq('id', personId).select().single()
    if (error) throw new Error('שמירת התמונה נכשלה')
    if (person?.avatar_path && person.avatar_path !== path) supabase.storage.from('avatars').remove([person.avatar_path])
    setEmployees(prev => prev.map(e => e.id === personId ? { ...e, ...data } : e))
    setManagers(prev => prev.map(m => m.id === personId ? { ...m, ...data } : m))
    if (currentUser?.id === personId) setCurrentUser(u => ({ ...u, ...data }))
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, file ? 'עדכון תמונה' : 'הסרת תמונה', `${file ? 'עדכן' : 'הסיר'} תמונה של ${data.full_name}`)
  }

  async function updateEmployee(id, patch) {
    const { data, error } = await supabase.from('profiles').update(patch).eq('id', id).select().single()
    if (!error && data) {
      setEmployees(prev => prev.map(e => e.id === id ? { ...e, ...data } : e))
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'עריכת עובד', `עדכן פרטי עובד: ${data.full_name}`)
    }
    if (error) throw error
  }

  async function addShift(shift) {
    const emp = [...employees, ...hourlyManagers, currentUser].find(e => e?.email === shift.employee_email)
    const { data, error } = await supabase.from('shifts').insert({ ...shift, employee_id: emp?.id, status: 'pending' }).select().single()
    if (!error && data) {
      setShifts(prev => [data, ...prev])
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הוספת משמרת', `הוסיף משמרת לעובד ${shift.employee_name} בתאריך ${shift.date}`)

      // only an employee's own entry needs to alert the managers
      if (currentUser?.role !== 'admin' || emp?.id === currentUser?.id) {
        const isManual = shift.is_manual
        await notifyAdmins(
          isManual ? '📋 משמרת ידנית חדשה' : '⏰ משמרת חדשה',
          `${shift.employee_name} ${isManual ? 'הזין משמרת ידנית' : 'סיים משמרת'} בתאריך ${shift.date} — ממתין לאישור`,
          isManual ? 'warning' : 'info'
        )
      }
    }
    if (error) throw error
  }

  // ── Clock in / out (times come from the server, see clock_in/clock_out SQL functions) ──
  function upsertShiftLocal(row) {
    setShifts(prev => prev.some(s => s.id === row.id) ? prev.map(s => s.id === row.id ? row : s) : [row, ...prev])
  }

  // Location check: only asks for GPS when the manager turned the store check on
  async function clockLocation() {
    const { data: st } = await supabase.from('store_settings').select('geofence_enabled').eq('id', 1).maybeSingle()
    if (!st?.geofence_enabled) return { p_lat: null, p_lng: null, p_acc: null }
    const pos = await getPosition()
    return { p_lat: pos.coords.latitude, p_lng: pos.coords.longitude, p_acc: pos.coords.accuracy }
  }

  async function clockIn() {
    const loc = await clockLocation()
    const { data, error } = await supabase.rpc('clock_in_geo', loc)
    if (error) throw error
    upsertShiftLocal(data)
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'תחילת משמרת', `התחיל משמרת בשעה ${data.start_time}`)
    return data
  }

  async function clockOut() {
    const loc = await clockLocation()
    const { data, error } = await supabase.rpc('clock_out_geo', loc)
    if (error) throw error
    upsertShiftLocal(data)
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'סיום משמרת', `סיים משמרת ${data.start_time}–${data.end_time}`)
    await notifyAdmins('⏰ משמרת חדשה', `${data.employee_name} סיים משמרת ${data.start_time}–${data.end_time} בתאריך ${data.date} — ממתין לאישור`, 'info')
    return data
  }

  // Employee fixes / removes their own shift while it is still pending (checked again on the server)
  async function employeeUpdateShift(id, { date, start_time, end_time, notes }) {
    const before = shifts.find(s => s.id === id)
    const { data, error } = await supabase.rpc('employee_update_shift', { p_id: id, p_date: date, p_start: start_time, p_end: end_time, p_notes: notes || '' })
    if (error) throw error
    upsertShiftLocal(data)
    const was = before ? `${before.date} ${before.start_time}–${before.end_time}` : ''
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'עריכת משמרת', `תיקן משמרת ${was} ← ${data.date} ${data.start_time}–${data.end_time}`)
    await notifyAdmins('✏️ משמרת עודכנה', `${data.employee_name} תיקן משמרת: ${data.date} ${data.start_time}–${data.end_time} — ממתין לאישור`, 'info')
    return data
  }

  async function employeeRemoveShift(id) {
    const s = shifts.find(x => x.id === id)
    const { error } = await supabase.rpc('employee_remove_shift', { p_id: id })
    if (error) throw error
    setShifts(prev => prev.filter(x => x.id !== id))
    if (s) {
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'מחיקת משמרת', `מחק משמרת ${s.date} ${s.start_time}–${s.end_time || ''}`)
      await notifyAdmins('🗑️ משמרת נמחקה', `${s.employee_name} מחק משמרת שהוזנה בטעות: ${s.date} ${s.start_time}–${s.end_time || ''}`, 'info')
    }
  }

  async function adminCloseShift(id, endAt) {
    const { data, error } = await supabase.rpc('admin_close_shift', { p_shift_id: id, p_end_at: endAt.toISOString() })
    if (error) throw error
    upsertShiftLocal(data)
    await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'סגירת משמרת', `סגר משמרת פתוחה של ${data.employee_name} בשעה ${data.end_time}`)
    return data
  }

  async function refreshShifts() {
    const { data } = await fetchAll(() => {
      let q = supabase.from('shifts').select('*').order('date', { ascending: false })
      if (currentUser?.role !== 'admin') q = q.eq('employee_id', currentUser?.id)
      return q
    })
    if (data) setShifts(data)
  }

  async function updateShiftStatus(id, status) {
    const { error } = await supabase.from('shifts').update({ status }).eq('id', id)
    if (!error) {
      setShifts(prev => prev.map(s => s.id === id ? { ...s, status } : s))
      const shift = shifts.find(s => s.id === id)
      const statusHe = status === 'approved' ? 'אישר' : 'דחה'
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, `${statusHe} משמרת`, `${statusHe} משמרת של ${shift?.employee_name} בתאריך ${shift?.date}`)

      const relatedNotif = notifications.find(n =>
        !n.read && n.message?.includes(shift?.employee_name) && n.message?.includes(shift?.date)
      )
      if (relatedNotif) {
        await markNotificationRead(relatedNotif.id)
      }
    }
    if (error) throw error
  }

  async function addBonus(bonus) {
    const emp = employees.find(e => e.email === bonus.employee_email)
    const { data, error } = await supabase.from('bonuses').insert({ ...bonus, employee_id: emp?.id }).select().single()
    if (!error && data) {
      setBonuses(prev => [data, ...prev])
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הוספת בונוס', `הוסיף בונוס של ₪${bonus.amount} לעובד ${bonus.employee_name}`)
    }
    if (error) throw error
  }

  async function updateBonus(id, patch) {
    const { error } = await supabase.from('bonuses').update(patch).eq('id', id)
    if (!error) {
      setBonuses(prev => prev.map(b => b.id === id ? { ...b, ...patch } : b))
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'עריכת בונוס', `עדכן בונוס — סכום חדש: ₪${patch.amount}`)
    }
    if (error) throw error
  }

  async function addScheduleEntry(entry) {
    const { data, error } = await supabase.from('weekly_schedule').insert(entry).select('*, profiles(full_name, color)').single()
    if (!error && data) {
      setWeeklySchedule(prev => [...prev, data])
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הוספת משמרת לסידור', `הוסיף משמרת לסידור שבועי`)
    }
    if (error) throw error
  }

  async function deleteScheduleEntry(id) {
    const { error } = await supabase.from('weekly_schedule').delete().eq('id', id)
    if (!error) {
      setWeeklySchedule(prev => prev.filter(e => e.id !== id))
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'מחיקת משמרת מסידור', `מחק משמרת מהסידור השבועי`)
    }
    if (error) throw error
  }

  async function updateScheduleEntry(id, patch) {
    const { error } = await supabase.from('weekly_schedule').update(patch).eq('id', id)
    if (!error) {
      setWeeklySchedule(prev => prev.map(e => e.id === id ? { ...e, ...patch } : e))
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'עריכת משמרת בסידור', `עדכן משמרת בסידור השבועי`)
    }
    if (error) throw error
  }

  async function saveDayNote(date, note) {
    if (!note.trim()) {
      const { error } = await supabase.from('day_notes').delete().eq('date', date)
      if (!error) {
        setDayNotes(prev => prev.filter(n => n.date !== date))
        await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'מחיקת הערת יום', `מחק הערה לתאריך ${date}`)
      }
      return
    }
    const { data, error } = await supabase.from('day_notes').upsert({ date, note }, { onConflict: 'date' }).select().single()
    if (!error && data) {
      setDayNotes(prev => {
        const exists = prev.find(n => n.date === date)
        return exists ? prev.map(n => n.date === date ? data : n) : [...prev, data]
      })
      await logActivity(currentUser?.id, currentUser?.name, currentUser?.email, 'הערת יום', `הוסיף/עדכן הערה לתאריך ${date}: ${note}`)
    }
    if (error) throw error
  }

  async function submitForm101(payload) {
    const { id, ...rest } = payload

    // employee_id is enforced server-side by RLS (own row or admin), but
    // pin it to the current user here too so a non-admin can never target
    // someone else's form.
    const isAdmin = currentUser?.role === 'admin'
    const employeeId = isAdmin ? (payload.employee_id || currentUser?.id) : currentUser?.id

    if (id) {
      const { data, error } = await supabase
        .from('form_101')
        .update({ ...rest, employee_id: employeeId })
        .eq('id', id)
        .select()
        .single()
      if (error) throw new Error(error.message || 'שגיאה בשמירת הטופס')
      return data
    }

    const { data, error } = await supabase
      .from('form_101')
      .insert({ ...payload, employee_id: employeeId })
      .select()
      .single()
    if (error) throw new Error(error.message || 'שגיאה בשמירת הטופס')
    return data
  }

  return (
    <AppContext.Provider value={{
      setAvatar,
      directory,
      employees, shifts, bonuses, weeklySchedule, dayNotes,
      notifications, unreadCount, scheduleVersion,
      currentUser, currentRole, currentUserEmail,
      loading, authNotice, isSuperAdmin, can, systemLocked, setSystemLock, payRules, setWageThreshold, advances, requestAdvance, addAdvance, decideAdvance, updateAdvance, deleteAdvance, loadAdvances, isHourlyManager, canResolveShift, hourlyManagers, managers, isManager,
      login, logout, setMyLanguage,
      addEmployee, updateEmployee,
      addShift, updateShiftStatus,
      clockIn, clockOut, adminCloseShift, refreshShifts, employeeUpdateShift, employeeRemoveShift,
      addBonus, updateBonus,
      addScheduleEntry, deleteScheduleEntry, updateScheduleEntry,
      saveDayNote,
      logActivity,
      addNotification, notifyAdmins, markNotificationRead, markAllNotificationsRead,
      submitForm101,
    }}>
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  return useContext(AppContext)
}
