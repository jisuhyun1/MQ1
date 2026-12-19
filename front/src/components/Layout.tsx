import { useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { AnalysisProvider } from '../analysis/AnalysisProvider'
import { useAuth } from '../auth/authContext'
import { supabase } from '../lib/supabase'

/** 로그인한 사용자용 공통 레이아웃: 상단 메뉴 + 로그아웃 */
export default function Layout() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  async function handleLogout() {
    setBusy(true)
    await supabase.auth.signOut()
    setBusy(false)
    navigate('/login', { replace: true })
  }

  return (
    <div className="app">
      <header className="topbar">
        <strong className="brand">코디 조합 평가</strong>
        <nav className="nav">
          <NavLink to="/analyze">새 분석</NavLink>
          <NavLink to="/saved">저장 목록</NavLink>
        </nav>
        <div className="user">
          <span className="muted small">{session?.user.email}</span>
          <button type="button" className="link" onClick={handleLogout} disabled={busy}>
            로그아웃
          </button>
        </div>
      </header>
      <main className="page">
        {/* 사진 · 결과 상태는 로그인한 화면 안에서만 유지 (로그아웃하면 사라짐) */}
        <AnalysisProvider>
          <Outlet />
        </AnalysisProvider>
      </main>
    </div>
  )
}
