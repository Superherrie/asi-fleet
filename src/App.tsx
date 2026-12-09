import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import Login from './pages/Login'
import ChangePassword from './pages/ChangePassword'
import SetPassword from './pages/SetPassword'
import Dashboard from './pages/Dashboard'
import MyLogs from './pages/driver/MyLogs'
import LogEditor from './pages/driver/LogEditor'
import Approvals from './pages/manager/Approvals'
import BranchVehicles from './pages/manager/BranchVehicles'
import Copiers from './pages/Copiers'
import Claims from './pages/Claims'
import Equipment from './pages/Equipment'
import VehicleOrders from './pages/VehicleOrders'
import Accruals from './pages/Accruals'
import ItEquipment from './pages/ItEquipment'
import Travellers from './pages/admin/Travellers'
import Imports from './pages/admin/Imports'
import Journals from './pages/admin/Journals'
import Payroll from './pages/admin/Payroll'
import Fleet from './pages/admin/Fleet'
import Admin from './pages/admin/Admin'
import Recon from './pages/admin/Recon'
import Inbox from './pages/admin/Inbox'

/** Landing page: admins get the dashboard, travellers go to My Travel Logs, everyone else (IT equipment administrators, people without a fleet card) to IT equipment */
function Home() { const { canViewAll, employee, isAdmin, isExternal, loading } = useAuth(); if (loading) return null; return isExternal ? <Navigate to="/claims" replace /> : canViewAll ? <Dashboard /> : employee || isAdmin ? <Navigate to="/my-logs" replace /> : <Navigate to="/it" replace /> }
function AdminOnly({ children }: { children: ReactNode }) { const { isAdmin, loading } = useAuth(); if (loading) return null; return isAdmin ? <>{children}</> : <Navigate to="/my-logs" replace /> }
/** Fleet master: admins edit; logins with the all-vehicle view get it read-only */
function ViewAllOnly({ children }: { children: ReactNode }) { const { canViewAll, loading } = useAuth(); if (loading) return null; return canViewAll ? <>{children}</> : <Navigate to="/my-logs" replace /> }
function ManagerOnly({ children }: { children: ReactNode }) { const { isManager, loading } = useAuth(); if (loading) return null; return isManager ? <>{children}</> : <Navigate to="/my-logs" replace /> }

// A "choose your password" link carries its one-time token before the #, as …/?th=<token>#/set-password. Mail filters that
// rewrite links can drop the part after the #, so the token alone is enough to open the set-password page.
if (new URLSearchParams(window.location.search).has('th') && !window.location.hash.startsWith('#/set-password')) window.location.hash = '#/set-password'

export default function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/set-password" element={<SetPassword />} />
          <Route element={<Layout />}>
            <Route path="/" element={<Home />} />
            <Route path="/my-logs" element={<MyLogs />} />
            <Route path="/logs/:id" element={<LogEditor />} />
            <Route path="/approvals" element={<ManagerOnly><Approvals /></ManagerOnly>} />
            <Route path="/branch" element={<BranchVehicles />} />
            <Route path="/copiers" element={<Copiers />} />
            <Route path="/claims" element={<Claims />} />
            <Route path="/equipment" element={<Equipment />} />
            <Route path="/new-vehicles" element={<VehicleOrders />} />
            <Route path="/travellers" element={<AdminOnly><Travellers /></AdminOnly>} />
            <Route path="/approvals/:id" element={<ManagerOnly><LogEditor readOnly /></ManagerOnly>} />
            <Route path="/imports/*" element={<AdminOnly><Imports /></AdminOnly>} />
            <Route path="/journals" element={<AdminOnly><Journals /></AdminOnly>} />
            <Route path="/recon" element={<AdminOnly><Recon /></AdminOnly>} />
            <Route path="/inbox" element={<AdminOnly><Inbox /></AdminOnly>} />
            <Route path="/payroll/*" element={<AdminOnly><Payroll /></AdminOnly>} />
            <Route path="/fleet/*" element={<ViewAllOnly><Fleet /></ViewAllOnly>} />
            <Route path="/accruals" element={<ViewAllOnly><Accruals /></ViewAllOnly>} />
            <Route path="/it/*" element={<ItEquipment />} />
            <Route path="/admin/*" element={<AdminOnly><Admin /></AdminOnly>} />
            <Route path="/change-password" element={<ChangePassword />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </AuthProvider>
  )
}
