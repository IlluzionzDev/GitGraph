import { Menu, type MenuItemConstructorOptions } from 'electron'

/**
 * Items send a command to the window, which owns the shortcuts. The window handles a key first and
 * marks it as used, so a shortcut never runs twice.
 */
export function buildMenu(send: (command: string) => void): void {
  const item = (label: string, command: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    ...(accelerator && { accelerator }),
    click: () => send(command)
  })
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const mac = process.platform === 'darwin'

  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: 'GitGraph',
            submenu: [
              { role: 'about' },
              separator,
              item('Settings…', 'app.settings', 'Cmd+,'),
              separator,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              separator,
              { role: 'quit' }
            ]
          } as MenuItemConstructorOptions
        ]
      : []),
    {
      label: 'File',
      submenu: [
        item('New Tab', 'tab.new', 'CmdOrCtrl+T'),
        item('Open Repository…', 'repo.open', 'CmdOrCtrl+O'),
        item('Clone Repository…', 'repo.clone', 'CmdOrCtrl+Shift+O'),
        item('Initialise Repository…', 'repo.init'),
        separator,
        item('Close Tab', 'tab.close', 'CmdOrCtrl+W'),
        ...(mac ? [] : [separator, item('Settings…', 'app.settings', 'Ctrl+,'), { role: 'quit' } as const])
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        separator,
        item('Find Commit…', 'graph.search', 'CmdOrCtrl+F')
      ]
    },
    {
      label: 'View',
      submenu: [
        item('Command Palette…', 'app.palette', 'CmdOrCtrl+P'),
        separator,
        item('Code', 'section.code', 'Alt+1'),
        item('Pull Requests', 'section.pulls', 'Alt+2'),
        item('Pipelines', 'section.pipelines', 'Alt+3'),
        separator,
        item('Toggle Left Panel', 'view.sidebar', 'CmdOrCtrl+J'),
        item('Toggle Right Panel', 'view.details', 'CmdOrCtrl+K'),
        item('Toggle Terminal', 'view.terminal', 'Ctrl+`'),
        item('Activity Log', 'view.activity'),
        separator,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Repository',
      submenu: [
        item('Undo Git Action', 'repo.undo'),
        item('Redo Git Action', 'repo.redo'),
        separator,
        item('Fetch', 'repo.fetch', 'CmdOrCtrl+L'),
        item('Pull', 'repo.pull', 'CmdOrCtrl+Shift+L'),
        item('Push', 'repo.push', 'CmdOrCtrl+Shift+P'),
        separator,
        item('Create Branch…', 'branch.create', 'CmdOrCtrl+B'),
        item('New Pull Request…', 'pull.new', 'CmdOrCtrl+N'),
        item('Stash Changes…', 'stash.push', 'CmdOrCtrl+Shift+H'),
        item('Pop Latest Stash', 'stash.pop'),
        separator,
        item('Refresh', 'repo.refresh', 'CmdOrCtrl+R')
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [item('Keyboard Shortcuts', 'app.shortcuts', 'CmdOrCtrl+/')] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
