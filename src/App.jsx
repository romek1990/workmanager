import React from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AppProvider, useApp } from './context/AppContext'
import Sidebar from './components/layout/Sidebar'
import ProtectedRoute from './components/layout/ProtectedRoute'
import Login from './pages/Login'
import SetPassword from './pages/SetPassword'
import Dashboard from './pages/Dashboard'
import Employees from './pages/Employees'
import EmployeeProfile from './pages/EmployeeProfile'
import Shifts from './pages/Shifts'
import Bonuses from './pages/Bonuses'
import Advances from './pages/Advances'
import Contacts from './pages/Contacts'
import Reports from './pages/Reports'
import UserHome from './pages/UserHome'
import MyShifts from './pages/MyShifts'
import WeeklySchedule from './pages/WeeklySchedule'
import WorkSchedule from './pages/WorkSchedule'
import ActivityLogs from './pages/ActivityLogs'
import Form101 from './pages/Form101'
import Admin101 from './pages/Admin101'
import WhatsApp from './pages/WhatsApp'
import Managers from './pages/Managers'
import ClockScan, { PENDING_CLOCK_KEY } from './pages/ClockScan'
import QrCodes from './pages/QrCodes'
import Invoices from './pages/Invoices'
import Payslips from './pages/Payslips'
import MyPayslips from './pages/MyPayslips'
import { MeshBackground } from './components/ui'
import { t, useLang } from './i18n'



// Scanned a QR code while logged out: remember it, log in, then finish the clock-in/out
function RememberClock() {
  const { search } = useLocation()
  try { sessionStorage.setItem(PENDING_CLOCK_KEY, search || '?a=in') } catch {}
  return <Navigate to="/login" replace />
}

function HomeRedirect({ role, tracksHours }) {
  let pending = null
  try { pending = sessionStorage.getItem(PENDING_CLOCK_KEY) } catch {}
  if (pending && (role !== 'admin' || tracksHours)) return <Navigate to={`/clock${pending}`} replace />
  return <Navigate to={role === 'admin' ? '/' : '/my-home'} replace />
}

function AppRoutes() {
  const { currentUser, loading } = useApp()
  useLang() // re-render the whole app when the language changes
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <MeshBackground />
        <div className="text-center relative z-10">
          <div className="w-10 h-10 border-2 border-brand-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
          <p className="text-sm text-gray-400">{t('טוען...')}</p>
        </div>
      </div>
    )
  }
  if (!currentUser) {
    return (
      <>
        <MeshBackground />
        <div className="relative z-10">
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/set-password" element={<SetPassword />} />
            <Route path="/clock" element={<RememberClock />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </div>
      </>
    )
  }
  return (
    <div className="flex min-h-screen">
      <MeshBackground />
      <Sidebar />
      <main className="relative z-10 flex-1 min-w-0 min-h-screen w-full pt-14 md:pt-0">
        <Routes>
          <Route path="/set-password" element={<SetPassword />} />
          <Route path="/" element={<ProtectedRoute requiredRole="admin"><Dashboard /></ProtectedRoute>} />
          <Route path="/employees" element={<ProtectedRoute requiredRole="admin"><Employees /></ProtectedRoute>} />
          <Route path="/employees/:id" element={<ProtectedRoute requiredRole="admin"><EmployeeProfile /></ProtectedRoute>} />
          <Route path="/shifts" element={<ProtectedRoute requiredRole="admin"><Shifts /></ProtectedRoute>} />
          <Route path="/weekly-schedule" element={<ProtectedRoute requiredRole="admin"><WeeklySchedule /></ProtectedRoute>} />
          <Route path="/bonuses" element={<ProtectedRoute requiredRole="admin"><Bonuses /></ProtectedRoute>} />
          <Route path="/contacts" element={<ProtectedRoute requiredRole="admin"><Contacts /></ProtectedRoute>} />
          <Route path="/advances" element={<ProtectedRoute requiredRole="admin"><Advances /></ProtectedRoute>} />
          <Route path="/reports" element={<ProtectedRoute requiredRole="admin"><Reports /></ProtectedRoute>} />
          <Route path="/messages" element={<ProtectedRoute requiredRole="admin"><WhatsApp /></ProtectedRoute>} />
          <Route path="/whatsapp" element={<Navigate to="/messages" replace />} />
          <Route path="/invoices" element={<ProtectedRoute requiredRole="admin"><Invoices key="upload" source="upload" /></ProtectedRoute>} />
          <Route path="/invoices-email" element={<ProtectedRoute requiredRole="admin"><Invoices key="email" source="email" /></ProtectedRoute>} />
          <Route path="/payslips" element={<ProtectedRoute requiredRole="admin"><Payslips /></ProtectedRoute>} />
          <Route path="/my-payslips" element={<ProtectedRoute><MyPayslips /></ProtectedRoute>} />
          <Route path="/managers" element={<ProtectedRoute requiredRole="admin"><Managers /></ProtectedRoute>} />
          <Route path="/activity-logs" element={<ProtectedRoute requiredRole="admin"><ActivityLogs /></ProtectedRoute>} />
          <Route path="/my-home" element={<ProtectedRoute><UserHome /></ProtectedRoute>} />
          <Route path="/my-shifts" element={<ProtectedRoute><MyShifts /></ProtectedRoute>} />
          <Route path="/schedule" element={<ProtectedRoute><WorkSchedule /></ProtectedRoute>} />
          <Route path="/clock" element={<ProtectedRoute><ClockScan /></ProtectedRoute>} />
          <Route path="/qr-codes" element={<ProtectedRoute requiredRole="admin"><QrCodes /></ProtectedRoute>} />
          <Route path="*" element={<HomeRedirect role={currentUser.role} tracksHours={!!currentUser.tracks_hours} />} />
          <Route path="/form-101" element={<ProtectedRoute><Form101 /></ProtectedRoute>} />
<Route path="/admin-101" element={<ProtectedRoute requiredRole="admin"><Admin101 /></ProtectedRoute>} />
        </Routes>
      </main>
    </div>
  )
}

export default function App() {
  return (
    <AppProvider>
      <AppRoutes />
    </AppProvider>
  )
}
