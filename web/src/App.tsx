import styles from './App.module.css'

function App() {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.title}>LoreIQ</h1>
        <span className={styles.tagline}>Co-DM</span>
      </header>
      {/* The chat screen fills this in step 1.4. */}
      <main className={styles.main} />
    </div>
  )
}

export default App
