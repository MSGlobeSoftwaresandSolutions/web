const { app, BrowserWindow, dialog, ipcMain, shell, utilityProcess } = require('electron')
const { createServer: createNetServer } = require('node:net')
const path = require('node:path')
const fs = require('node:fs/promises')

try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'))
} catch {
  // Packaged installs can provide GOLDAPI_KEY through the process environment.
}

let apiProcess
let apiExited = false
let mainWindow
let quitting = false

function reserveLocalPort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Unable to allocate a local API port'))
        return
      }

      server.close((error) => {
        if (error) reject(error)
        else resolve(address.port)
      })
    })
  })
}

async function waitForApi(port) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (apiExited) {
      throw new Error('The local Tijori service stopped during startup. Check its logs and restart Tijori.')
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(Math.min(1000, Math.max(1, deadline - Date.now()))),
      })
      if (response.ok) return
    } catch {
      const remaining = deadline - Date.now()
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining)))
    }
  }

  throw new Error('The local Tijori service did not become ready within 30 seconds.')
}

async function startApi() {
  const port = await reserveLocalPort()
  const userDataPath = app.getPath('userData')
  const databasePath = path.join(userDataPath, 'tijori.db')
  const apiPath = path.join(app.getAppPath(), 'desktop-build', 'api.cjs')
  const uiPath = path.join(app.getAppPath(), 'dist')

  await fs.mkdir(userDataPath, { recursive: true })

  const freshInstallMarker = path.join(path.dirname(app.getAppPath()), 'tijori-fresh-install.marker')
  const freshInstallHandled = path.join(userDataPath, 'fresh-install-marker-handled')
  let isFreshInstall = false
  if (app.isPackaged) {
    try {
      await fs.access(freshInstallMarker)
      try {
        await fs.access(freshInstallHandled)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        isFreshInstall = true
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  if (isFreshInstall) {
    await Promise.all([
      fs.rm(databasePath, { force: true }),
      fs.rm(`${databasePath}-wal`, { force: true }),
      fs.rm(`${databasePath}-shm`, { force: true }),
    ])
  }

  try {
    await fs.access(databasePath)
  } catch {
    const initialDatabase = path.join(app.getAppPath(), 'desktop-build', 'initial.db')
    await fs.copyFile(initialDatabase, databasePath)
  }

  if (isFreshInstall) {
    // The installer marker lives under Program Files and may not be removable
    // by a standard user. Remember that it has been handled in writable app data.
    await fs.writeFile(freshInstallHandled, 'handled', 'utf8')
  }

  apiProcess = utilityProcess.fork(apiPath, [], {
    cwd: app.getPath('userData'),
    env: {
      ...process.env,
      DATABASE_URL: `file:${databasePath.replace(/\\/g, '/')}`,
      HOST: '127.0.0.1',
      PORT: String(port),
      TIJORI_DATA_DIR: userDataPath,
      TIJORI_MODE: 'desktop',
      TIJORI_UI_DIST: uiPath,
    },
    stdio: 'pipe',
    serviceName: 'Tijori local API',
  })

  apiProcess.on('exit', (code) => {
    apiExited = true
    if (!quitting && code !== 0) {
      dialog.showErrorBox(
        'Tijori service stopped',
        `The local service stopped unexpectedly (exit ${code ?? 'unknown'}). Restart Tijori to continue.`,
      )
      app.quit()
    }
  })

  await waitForApi(port)
  return port
}

async function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#0b1220',
    icon: path.join(app.getAppPath(), 'dist', 'tijori.ico'),
    autoHideMenuBar: true,
    show: false,
    fullscreen: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow.setMenuBarVisibility(false)
    mainWindow.setFullScreen(true)
    mainWindow.show()
  })
  await mainWindow.loadURL(`http://127.0.0.1:${port}/`)
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.tijori.jewelleryerp')

  try {
    await fs.rm(path.join(app.getPath('userData'), 'google-drive-token.bin'), { force: true })
    const port = await startApi()
    await createMainWindow(port)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    dialog.showErrorBox('Unable to start Tijori', message)
    app.quit()
  }
})

app.on('before-quit', () => {
  quitting = true
  if (apiProcess && !apiExited) {
    apiProcess.kill()
  }
})

ipcMain.on('tijori:exit', () => app.quit())
ipcMain.on('tijori:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
})

ipcMain.handle('tijori:save-pdf', async (event, { fileName, bytes }) => {
  if (typeof fileName !== 'string' || !Array.isArray(bytes) || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error('Invalid PDF data')
  }

  const owner = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(owner, {
    title: 'Save PDF to share',
    defaultPath: fileName,
    filters: [{ name: 'PDF document', extensions: ['pdf'] }],
  })
  if (result.canceled || !result.filePath) return { canceled: true }

  await fs.writeFile(result.filePath, Buffer.from(bytes))
  shell.showItemInFolder(result.filePath)
  return { canceled: false, filePath: result.filePath }
})



app.on('window-all-closed', () => {
  app.quit()
})

app.on('activate', () => {
  if (mainWindow === null) app.quit()
})
