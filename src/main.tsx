import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import MobileAccess from './ui/MobileAccess'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {import.meta.env.MODE === 'mobile' ? <MobileAccess><App /></MobileAccess> : <App />}
  </StrictMode>,
)
