import styles from './App.module.css'
import { ChatScreen } from './chat/ChatScreen'

function App() {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.title}>LoreIQ</h1>
        <span className={styles.tagline}>Co-DM</span>
      </header>
      <main className={styles.main}>
        <ChatScreen />
      </main>
    </div>
  )
}

export default App
