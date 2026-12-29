import { contextBridge, ipcRenderer } from 'electron';

/**
 * Expose a safe, typed API to the renderer process.
 * The renderer calls window.api.*: no direct Node.js access.
 */
contextBridge.exposeInMainWorld('api', {
  // ── Config ──
  getConfig: (key: string) => ipcRenderer.invoke('config:get', key),
  setConfig: (key: string, value: unknown) => ipcRenderer.invoke('config:set', key, value),
  getAllConfig: () => ipcRenderer.invoke('config:getAll'),

  // ── Instances ──
  listInstances: () => ipcRenderer.invoke('instances:list'),
  addInstance: (instance: unknown) => ipcRenderer.invoke('instances:add', instance),
  removeInstance: (name: string) => ipcRenderer.invoke('instances:remove', name),
  testInstance: (instance: unknown) => ipcRenderer.invoke('instances:test', instance),

  // ── Server ──
  startServer: (instanceName?: string) => ipcRenderer.invoke('server:start', instanceName),
  stopServer: () => ipcRenderer.invoke('server:stop'),
  getServerStatus: () => ipcRenderer.invoke('server:status'),

  // ── Tools ──
  listTools: () => ipcRenderer.invoke('tools:list'),
  executeTool: (name: string, args: Record<string, unknown>) =>
    ipcRenderer.invoke('tools:execute', name, args),

  getPrompt: (name: string, args: Record<string, string>) => ipcRenderer.invoke('prompts:get', name, args),

  // ── MCP Apps views + doctor ──
  readResource: (uri: string) => ipcRenderer.invoke('resources:read', uri),
  runDoctor: (instance?: string) => ipcRenderer.invoke('doctor:run', instance),

  // ── AI clients on this computer ──
  listAiClients: () => ipcRenderer.invoke('clients:list'),
  installAiClients: (instanceName: string, ids: string[]) => ipcRenderer.invoke('clients:install', instanceName, ids),

  // ── Browser sign-in ──
  signInOptions: (instanceUrl: string) => ipcRenderer.invoke('signin:options', instanceUrl),
  startSignIn: (instanceUrl: string, kind: string) => ipcRenderer.invoke('signin:start', instanceUrl, kind),
  finishSignIn: (code: string) => ipcRenderer.invoke('signin:finish', code),
  stopSignIn: () => ipcRenderer.invoke('signin:stop'),

  // ── Audit ──
  getAuditLogs: (limit?: number) => ipcRenderer.invoke('audit:getLogs', limit),

  // ── System ──
  getVersion: () => ipcRenderer.invoke('system:getVersion'),
  openExternal: (url: string) => ipcRenderer.invoke('system:openExternal', url),
  selectDirectory: () => ipcRenderer.invoke('system:selectDirectory'),
  getServerPath: () => ipcRenderer.invoke('system:getServerPath'),

  // ── AI Chat ──
  generateReport: (params: unknown) => ipcRenderer.invoke('report:generate', params),
  listModels: (provider: string, apiKey: string) => ipcRenderer.invoke('models:list', provider, apiKey),
  sendChat: (params: unknown) => ipcRenderer.invoke('chat:send', params),
  stopChat: (runId: string) => ipcRenderer.send('chat:stop', runId),
  onChatStep: (listener: (runId: string, tool: string) => void) => {
    const handler = (_event: unknown, runId: string, tool: string): void => listener(runId, tool);
    ipcRenderer.on('chat:step', handler);
    return () => { ipcRenderer.removeListener('chat:step', handler); };
  },
});
