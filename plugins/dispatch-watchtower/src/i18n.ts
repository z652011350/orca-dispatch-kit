import type { Limits, Locale, Snapshot, WakeState, WorkerView } from './protocol'
import type { Route, RoutingConfig } from './routing-schema'
import { slots } from './routing-schema'

export function resolveLocale(setting: unknown, native: string): Locale {
  if (setting === 'en' || setting === 'zh-CN') return setting
  return /^zh/i.test(native) ? 'zh-CN' : 'en'
}

const en = {
  title: 'Control Tower',
  language: 'Switch to Chinese',
  languageError: 'Could not sync language. Try again.',
  view: 'View',
  live: 'Live',
  autoWakeCoordinator: 'Auto-wake',
  notifyOwner: 'L2 Notify',
  on: 'On',
  off: 'Off',
  autoWakeHint:
    'At L1/L2, ping the coordinator only for supervised local workers that pass Orca’s native worker-show checks.',
  notifyHint: 'Show a desktop notification only when a task enters L2.',
  alertSaveError: (name: string) => 'Could not save ' + name + '. Try again.',
  sessions: 'Sessions',
  routing: 'Routing',
  idle: 'All quiet',
  healthy: (n: number) => n + ' on track',
  active: (n: number) => n + (n === 1 ? ' task' : ' tasks'),
  total: (n: number) => n + (n === 1 ? ' task' : ' tasks'),
  formula: 'Tasks = On track + Waiting on you + L1 + L2',
  stage: { working: 'On track', waiting: 'Waiting on you', L1: 'Quick look', L2: 'Bonk it' },
  waitingCount: 'Waiting',
  flow: 'On track → L1 Quick look → L2 Bonk it',
  guide: (n: number, m: number) =>
    `L1 starts at ${n} ${n === 1 ? 'tool failure' : 'consecutive tool failures'} or ${m} min quiet after an activity check. L2 doubles each threshold. Automatic pings for supervised local dispatches are off by default.`,
  waitingGuide: 'Waiting on you means Orca needs an approval or reply. No alert or ping is sent.',
  circuitBreaker:
    'The coordinator or workflow decides when to escalate to L3. Use Orca’s Needs you card only if two rounds fail to resolve the issue, requirements conflict, a decision is irreversible or high-risk, or a quota or authorization problem leaves no way forward.',
  showFlow: 'Escalation guide',
  clearFilter: 'Clear filter',
  noMatches: 'No workers at this stage',
  warnings: {
    partial: 'Partial workspace scan',
    unavailable: 'Some workspaces unavailable',
    capped: 'Showing the 100 most recently active workers',
    storage: 'Unable to save health data',
    scan: 'Workspace scan unavailable'
  },
  notification: 'L2 Bonk it · Control Tower',
  notificationBody: 'Open Live to check recent activity and see whether the coordinator was pinged.',
  retry: 'Retry worker',
  loading: 'Loading workers',
  empty: 'No active workers',
  waiting: 'Waiting for Orca activity. Chat coverage depends on the agent.',
  worker: 'Worker',
  openTask: 'Open',
  openWorkspace: 'Open workspace',
  opening: 'Opening…',
  navigation: {
    workspace: 'Orca can only open the workspace for this chat. Check the tab’s Orca session ID before replying.',
    stale: 'This task changed or closed. Check the current list.',
    unavailable: 'No supported target for this task.',
    failed: 'Could not confirm the switch. Check Orca and try again.'
  },
  chat: 'Chat',
  terminal: 'Terminal',
  current: { L1: 'Watching', L2: 'Escalated' },
  wake: { L1: 'Ping coordinator', L2: 'Bonk via coordinator' },
  autoSent: (bot: string, n: number) => 'Auto-pinged ' + bot + ' (' + n + '/2)',
  manualSent: (bot: string) => 'You pinged ' + bot,
  cooldown: 'Ping cooldown until ',
  wakeStatus: {
    not_sent: 'No ping at this level. You can ping manually.',
    auto_wake_disabled: 'Auto-ping is off. You can still ping manually.',
    incident_cap: 'Both automatic pings used for this alert.',
    no_owner: 'No valid coordinator for this workspace.',
    no_dispatch: 'Not a supervised dispatch; skipping ping.',
    live_active: 'Orca reports live activity; skipping ping.',
    home_of_bot: 'Bot home workspace. Skipped to prevent a loop.',
    unmatched_workspace: 'No unique local workspace match.',
    error: 'Could not confirm the ping. Check the local CLI.',
    pending: 'Contacting the coordinator…',
    stale: 'Task changed. Check its latest status.'
  },
  quota: 'Quota left',
  quotaRefresh: 'Refresh',
  quotaTime: 'Checked',
  quotaError: 'Quota check failed. See Routing.',
  quotaMissing: 'Quota helper unavailable.',
  quotaLow: 'Below 15% quota. See Routing.',
  quotaFailed: 'Check failed',
  quotaReady: 'Local setup found',
  quotaEmpty: 'No windows reported',
  window: (index: number) => 'Window ' + index,
  week: 'Weekly',
  units: { d: 'd', h: 'h', m: 'm' },
  more: 'Show more',
  triggers: {
    human: 'Orca is waiting for your approval or reply.',
    failures: (n: number) => n + (n === 1 ? ' consecutive tool failure' : ' consecutive tool failures'),
    idle: (n: number, at: number) => n + ' min quiet (threshold ' + at + ' min)'
  },
  next: (n: number, m: number) => 'L2 after ' + n + ' consecutive failures or ' + m + ' min quiet.',
  guidance: {
    waiting: 'This is a normal pause. Open the task to respond when ready.',
    L1: 'Check progress first. A long chat task may still be running.',
    L2: 'If stuck, ask the coordinator to consider a read-only S4 review by another model family.'
  },
  workers: 'Copy task list',
  copyWorkers: 'Copy the command to list active tasks',
  liveCheck: 'Copy live check',
  copyLive: 'Copy the command to inspect recent local worktrees',
  ask: 'Copy ask cmd',
  copyAsk: 'Copy a follow-up command for this session',
  copied: 'Copied',
  manual: 'Select and copy the text below',
  copyError: 'Copy unavailable. Try again.',
  history: 'Settled alerts',
  resolved: 'Settled',
  clear: 'Clear settled alerts',
  clearError: 'Could not clear history.',
  noHistory: 'No settled alerts',
  past: 'Past sessions',
  refreshSessions: 'Refresh sessions',
  metadata: 'Read-only · Local metadata',
  truncated: 'Latest 50 only',
  filter: 'Filter sessions',
  search: 'Title, agent, branch or ID',
  historyError: 'History unavailable',
  refresh: 'Refresh to try again.',
  loadingSessions: 'Loading sessions',
  noSessions: 'No local sessions',
  noSearch: 'No matching sessions',
  running: 'live',
  untitled: 'Untitled',
  routingHeading: 'Model routing',
  reload: 'Reload routing file',
  routingLoading: 'Loading routes',
  path: 'Local file',
  defaults: 'Using built-in defaults until saved',
  saved: 'Routing saved',
  conflictError: 'The file changed. Copy your edits, then reload before saving.',
  resetDone: 'Default routing restored',
  saveError: 'Could not save. Check the file and try again.',
  mirrorError: 'Saved to disk. Storage summary unavailable.',
  invalid: 'Invalid or unreadable file. Repair and reload, or reset all slots.',
  loadRoutingError: 'Routing unavailable. Reload to try again.',
  dirty: 'Unsaved changes',
  invalidDraft: 'Choose at least one tier per slot and check model IDs and notes.',
  slot: {
    S1: 'Coordinator',
    S2: 'Heavy Engineering',
    S3: 'Fast Read-Only / Bulk',
    S4: 'Heterogeneous Review / Judge',
    S5: 'Raster Image / Mockup'
  },
  primary: 'Primary',
  fallback: 'Fallback',
  enabled: 'Enabled',
  disabled: 'Disabled',
  edit: 'Edit',
  close: 'Close',
  agent: 'Agent',
  effort: 'Effort',
  model: 'Model',
  defaultModel: 'Agent default',
  pick: 'Local Pi models',
  effortLabels: {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra high',
    ultra: 'Ultra',
    max: 'Max'
  },
  tiers: 'Work tiers',
  notes: 'Notes',
  save: 'Save',
  reset: 'Reset',
  copySummary: 'Copy summary',
  confirmReset: 'Replace all five slots and unsaved edits with defaults?',
  confirm: 'Reset all',
  cancel: 'Cancel',
  discard: 'Discard unsaved edits and reload the local file?',
  confirmReload: 'Reload',
  prompt: 'What blocked progress and what remains unverified?'
}
export type Words = typeof en

const zh: Words = {
  title: '调度塔',
  language: '切换至英文',
  languageError: '语言同步失败，请重试。',
  view: '视图',
  live: '实时',
  autoWakeCoordinator: '自动唤醒',
  notifyOwner: 'L2 提醒',
  on: '开',
  off: '关',
  autoWakeHint: '仅当本机受管任务进入 L1/L2 且通过 Orca 原生 worker-show 检查时，才唤醒总控。',
  notifyHint: '仅在任务进入 L2 时发送桌面通知。',
  alertSaveError: (name) => '无法保存“' + name + '”，请重试。',
  sessions: '会话',
  routing: '路由',
  idle: '暂无任务',
  healthy: (n) => n + ' 个任务顺畅干活',
  active: (n) => n + ' 个任务',
  total: (n) => '当前任务 ' + n,
  formula: '任务总数 = 顺畅干活 + 等你点一下 + L1 + L2',
  stage: { working: '顺畅干活', waiting: '等你点一下', L1: '简单看看', L2: '他有问题，锤他' },
  waitingCount: '等你点一下',
  flow: '顺畅干活 → L1 简单看看 → L2 他有问题，锤他',
  guide: (n, m) =>
    `工具连续失败 ${n} 次，或核对活动后确认已静默 ${m} 分钟，触发 L1。L2 的两项阈值翻倍。自动唤醒默认关闭，仅适用于本机受管派工任务。`,
  waitingGuide: '“等你点一下”表示 Orca 正在等你审批或回复，不会触发告警或唤醒总控。',
  circuitBreaker:
    'L3 熔断由总控或工作流判断。只有调整两轮仍未解决、需求相互矛盾、面临不可逆或高风险决策，或确认配额、授权问题已阻断所有可行方案时，才通过 Orca 原生 Needs you 卡片请负责人介入。',
  showFlow: '升级说明',
  clearFilter: '清除筛选',
  noMatches: '该阶段暂无任务',
  warnings: {
    partial: '仅扫描了部分工作区',
    unavailable: '部分工作区不可用',
    capped: '仅显示最近活跃的 100 个任务',
    storage: '无法保存运行状态',
    scan: '无法扫描工作区'
  },
  notification: 'L2 他有问题，锤他 · 调度塔',
  notificationBody: '请到实时页查看任务的最新活动和总控唤醒状态。',
  retry: '重试连接',
  loading: '正在加载任务',
  empty: '暂无活跃任务',
  waiting: '正在等待 Orca 上报活动，聊天模式的覆盖情况取决于智能体。',
  worker: '执行任务',
  openTask: '打开',
  openWorkspace: '打开工作区',
  opening: '正在打开…',
  navigation: {
    workspace: '此聊天只能定位到工作区，回复前请核对页签的 Orca 会话 ID。',
    stale: '任务已变化或关闭，请核对当前任务列表。',
    unavailable: '此任务缺少可用的定位信息。',
    failed: '未能确认切换结果，请检查 Orca 后重试。'
  },
  chat: '聊天',
  terminal: '终端',
  current: { L1: '提醒中', L2: '提醒中' },
  wake: { L1: '喊总控看看', L2: '叫总控来锤' },
  autoSent: (bot, n) => '已自动叫醒 ' + bot + '（第 ' + n + '/2 次）',
  manualSent: (bot) => '已手动叫醒 ' + bot,
  cooldown: '唤醒冷却到 ',
  wakeStatus: {
    not_sent: '这一级还没喊过总控，可以手动唤醒。',
    auto_wake_disabled: '自动唤醒已关，仍可手动喊总控。',
    incident_cap: '这次提醒已自动喊过两次总控。',
    no_owner: '这个工作区没有可联系的总控。',
    no_dispatch: '非受管派工任务，跳过唤醒。',
    live_active: 'Orca 原生复核显示仍在活动，跳过唤醒。',
    home_of_bot: '这是总控自己的工作区，跳过唤醒以免循环。',
    unmatched_workspace: '没能唯一匹配本机工作区。',
    error: '未能确认唤醒结果，请检查本机命令行。',
    pending: '正在联系总控…',
    stale: '任务有变化，请查看最新状态。'
  },
  quota: '剩余配额',
  quotaRefresh: '刷新',
  quotaTime: '上次检查',
  quotaError: '配额检查出错，请查看路由页。',
  quotaMissing: '找不到配额检查脚本。',
  quotaLow: '有配额剩余不足 15%，请查看路由页。',
  quotaFailed: '检查失败',
  quotaReady: '已找到本地配置',
  quotaEmpty: '未返回配额窗口',
  window: (index) => '窗口 ' + index,
  week: '每周',
  units: { d: ' 天', h: ' 小时', m: ' 分钟' },
  more: '显示更多',
  triggers: {
    human: 'Orca 正在等你批准操作或回复问题。',
    failures: (n) => '工具连续失败 ' + n + ' 次',
    idle: (n, at) => '静默 ' + n + ' 分钟（阈值 ' + at + ' 分钟）'
  },
  next: (n, m) => '连续失败 ' + n + ' 次或静默 ' + m + ' 分钟就会升到 L2。',
  guidance: {
    waiting: '这是正常等待。方便时打开任务处理即可。',
    L1: '先看看进度，聊天模式下的长任务可能还在干活。',
    L2: '确认卡住后，请总控考虑通过 S4 找另一家模型做只读复核。'
  },
  workers: '复制任务清单',
  copyWorkers: '复制列出当前任务的命令',
  liveCheck: '复制实时状态',
  copyLive: '复制查看本机近期工作区状态的命令',
  ask: '复制追问命令',
  copyAsk: '复制针对本次会话的追问命令',
  copied: '已复制',
  manual: '请选中并复制下方文本',
  copyError: '复制失败，请重试。',
  history: '已摆平的提醒',
  resolved: '已摆平',
  clear: '清空已摆平的提醒',
  clearError: '无法清空提醒记录。',
  noHistory: '暂无已摆平的提醒',
  past: '历史会话',
  refreshSessions: '刷新会话',
  metadata: '只读 · 本地元数据',
  truncated: '仅显示最近 50 条',
  filter: '筛选会话',
  search: '标题、智能体、分支或 ID',
  historyError: '历史会话不可用',
  refresh: '请刷新重试。',
  loadingSessions: '正在加载会话',
  noSessions: '暂无本地会话',
  noSearch: '没有匹配的会话',
  running: '运行中',
  untitled: '无标题',
  routingHeading: '模型路由',
  reload: '重新读取路由文件',
  routingLoading: '正在加载路由',
  path: '本地文件',
  defaults: '尚未保存，当前使用内置默认值',
  saved: '路由已保存',
  conflictError: '本地文件已变更。请先保留草稿内容，再重新加载。',
  resetDone: '已恢复默认路由',
  saveError: '保存失败，请检查文件后重试。',
  mirrorError: '文件已保存，插件存储中的摘要未更新。',
  invalid: '文件无效或不可读。请修复后重新加载，或重置全部槽位。',
  loadRoutingError: '路由不可用，请重新加载。',
  dirty: '有未保存的修改',
  invalidDraft: '每个槽位至少选择一个任务等级，并检查模型 ID 和备注。',
  slot: {
    S1: '协调者',
    S2: '重型工程',
    S3: '快速只读 / 批量处理',
    S4: '异构复核 / 裁判',
    S5: '位图生成 / 原型设计'
  },
  primary: '首选',
  fallback: '备选',
  enabled: '已启用',
  disabled: '已停用',
  edit: '编辑',
  close: '收起',
  agent: '智能体',
  effort: '推理强度',
  model: '模型',
  defaultModel: '智能体默认模型',
  pick: '本地 Pi 模型',
  effortLabels: { low: '低', medium: '中', high: '高', xhigh: '特高', ultra: '超高', max: '最高' },
  tiers: '任务等级',
  notes: '备注',
  save: '保存',
  reset: '重置默认',
  copySummary: '复制路由摘要',
  confirmReset: '将全部五个槽位和未保存的修改重置为默认值？',
  confirm: '全部重置',
  cancel: '取消',
  discard: '放弃未保存的修改并重新读取本地文件？',
  confirmReload: '重新加载',
  prompt: '是什么阻碍了进展，还有哪些事项未经验证？'
}
export const messages: Record<Locale, Words> = { en, 'zh-CN': zh }

export function statusBar(counts: Snapshot['counts'], locale: Locale) {
  const t = messages[locale]
  const total = counts.working + counts.waiting + counts.L1 + counts.L2
  const details = (['L2', 'L1'] as const).filter((l) => counts[l]).map((l) => l + ':' + counts[l])
  if (!details.length && counts.waiting) details.push(t.waitingCount + ':' + counts.waiting)
  const text = details.length ? [t.active(total), ...details].join(' · ') : total ? t.healthy(total) : t.idle
  const tone = counts.L2 ? 'danger' : counts.L1 ? 'warning' : counts.waiting || !total ? 'neutral' : 'success'
  const breakdown = [
    t.stage.working + ' ' + counts.working,
    t.stage.waiting + ' ' + counts.waiting,
    'L1:' + counts.L1,
    'L2:' + counts.L2
  ]
  const tooltip = t.active(total) + ' = ' + breakdown.join(' + ') + '\n' + t.flow
  return { id: 'health', text, tone, tooltip } as const
}

export function wakeText(t: Words, wake: WakeState) {
  const status = wake.status
  if (status.kind === 'sent')
    return status.manual ? t.manualSent(status.bot) : t.autoSent(status.bot, wake.count)
  if (status.kind === 'cooldown') {
    const date = new Date(status.until)
    return t.cooldown + [date.getHours(), date.getMinutes()].map((v) => String(v).padStart(2, '0')).join(':')
  }
  return t.wakeStatus[status.kind]
}

export function triggerText(t: Words, w: WorkerView, limits: Limits, now = Date.now()) {
  switch (w.trigger) {
    case 'idle':
      return t.triggers.idle(
        Math.floor((now - w.lastActivity) / 60000),
        (limits.idleMs / 60000) * (w.level === 'L2' ? 2 : 1)
      )
    case 'failures':
      return t.triggers.failures(w.failures)
    default:
      return t.triggers[w.trigger]
  }
}

export function describeRoute(t: Words, route: Route) {
  return [route.agent, route.model || t.defaultModel, t.effortLabels[route.effort]].join(' · ')
}

export function routingSummary(t: Words, config: RoutingConfig) {
  return slots
    .map((id) => {
      const slot = config.slots[id]
      return [
        id + ' ' + t.slot[id],
        slot.enabled ? t.enabled : t.disabled,
        slot.tiers.join('/'),
        t.primary + ' ' + describeRoute(t, slot.primary),
        t.fallback + ' ' + describeRoute(t, slot.fallback)
      ].join(' | ')
    })
    .join('\n')
}
