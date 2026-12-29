import type { Limits, Locale, Snapshot, WorkerView } from './protocol'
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
  sessions: 'Sessions',
  routing: 'Routing',
  idle: 'Idle',
  healthy: (n: number) => n + ' active · OK',
  active: (n: number) => n + ' active',
  total: (n: number) => n + ' Active',
  formula: 'Active = Healthy + L1 + L2 + L3',
  stage: { working: 'Healthy', L1: 'Align', L2: 'Consult', L3: 'Human' },
  flow: 'Healthy → L1 Coordinator check → L2 Cross-model review → L3 Owner decision',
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
  notification: 'L3 · Decision needed',
  notificationBody: 'Review blocked workers in Control Tower.',
  retry: 'Retry worker',
  loading: 'Loading workers',
  empty: 'No active workers',
  waiting: 'Waiting for Orca activity. Chat coverage depends on the agent.',
  worker: 'Worker',
  chat: 'Chat',
  terminal: 'Terminal',
  current: 'Active',
  more: 'Show more',
  triggers: {
    outage: 'Upstream rate limit or outage',
    human: 'Waiting for a person',
    failures: (n: number) => n + (n === 1 ? ' consecutive tool failure' : ' consecutive tool failures'),
    idle: (n: number, at: number) => n + ' min quiet (threshold ' + at + ' min)'
  },
  next: (n: number, m: number) => 'L2 at ' + n + ' failures or ' + m + ' min quiet.',
  humanTrigger: 'L3 on a human prompt or an upstream outage.',
  guidance: {
    L1: 'Coordinator: check progress and isolate the first failure.',
    L2: 'Ask a different model family for a read-only review.',
    L3: 'Owner: check the prompt or channel before deciding.'
  },
  workers: 'Workers',
  copyWorkers: 'Copy active dispatch listing',
  sessionQuery: 'Session query',
  copyQuery: 'Copy a history query for manual review',
  copied: 'Copied',
  manual: 'Select and copy the text below',
  copyError: 'Copy unavailable. Try again.',
  history: 'Resolved History',
  resolved: 'Resolved',
  clear: 'Clear resolved',
  clearError: 'Could not clear history.',
  noHistory: 'No resolved alerts',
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
  prompt: 'What blocked progress and what remains unverified?',
  keyword: 'failure'
}
export type Words = typeof en

const zh: Words = {
  title: '调度塔',
  language: '切换至英文',
  languageError: '语言同步失败，请重试。',
  view: '视图',
  live: '实时',
  sessions: '会话',
  routing: '路由',
  idle: '空闲',
  healthy: (n) => '运行 ' + n + ' · 正常',
  active: (n) => n + ' 活跃',
  total: (n) => '当前活跃 ' + n,
  formula: '活跃总数 = 正常 + L1 + L2 + L3',
  stage: { working: '正常', L1: '轻纠偏', L2: '异构会诊', L3: '人工拍板' },
  flow: '正常 → L1 协调者自查 → L2 异构二诊 → L3 人工决策',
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
  notification: 'L3 · 需要人工拍板',
  notificationBody: '请在调度塔查看受阻的任务。',
  retry: '重试连接',
  loading: '正在加载任务',
  empty: '暂无活跃任务',
  waiting: '正在等待 Orca 上报活动，聊天模式的覆盖情况取决于智能体。',
  worker: '执行任务',
  chat: '聊天',
  terminal: '终端',
  current: '活跃中',
  more: '显示更多',
  triggers: {
    outage: '上游限流或服务中断',
    human: '等待人工处理',
    failures: (n) => '连续 ' + n + ' 次工具失败',
    idle: (n, at) => '静默 ' + n + ' 分钟（阈值 ' + at + ' 分钟）'
  },
  next: (n, m) => '连续失败 ' + n + ' 次或静默 ' + m + ' 分钟将升级至 L2。',
  humanTrigger: '等待人工处理或上游中断时升级至 L3。',
  guidance: {
    L1: '请协调者确认进度，定位首次失败的原因。',
    L2: '请另一模型家族进行只读复核。',
    L3: '请负责人核对待处理请求或通道状态后拍板。'
  },
  workers: '任务列表',
  copyWorkers: '复制活跃任务查询命令',
  sessionQuery: '会话诊断',
  copyQuery: '复制会话查询命令，供手动检查',
  copied: '已复制',
  manual: '请选中并复制下方文本',
  copyError: '复制失败，请重试。',
  history: '历史告警（已恢复）',
  resolved: '已恢复',
  clear: '清空已恢复',
  clearError: '无法清空历史告警。',
  noHistory: '暂无已恢复告警',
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
  prompt: '是什么阻碍了进展，还有哪些事项未经验证？',
  keyword: '失败'
}
export const messages: Record<Locale, Words> = { en, 'zh-CN': zh }

export function statusBar(counts: Snapshot['counts'], locale: Locale) {
  const t = messages[locale]
  const total = counts.working + counts.L1 + counts.L2 + counts.L3
  const alerts = (['L3', 'L2', 'L1'] as const).filter((l) => counts[l]).map((l) => l + ':' + counts[l])
  const text = alerts.length ? [t.active(total), ...alerts].join(' · ') : total ? t.healthy(total) : t.idle
  const tone = counts.L3 ? 'danger' : alerts.length ? 'warning' : total ? 'success' : 'neutral'
  const breakdown = [
    t.stage.working + ' ' + counts.working,
    'L1:' + counts.L1,
    'L2:' + counts.L2,
    'L3:' + counts.L3
  ]
  const tooltip = t.active(total) + ' = ' + breakdown.join(' + ') + '\n' + t.flow
  return { id: 'health', text, tone, tooltip } as const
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
