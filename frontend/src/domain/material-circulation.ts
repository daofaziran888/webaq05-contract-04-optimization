export const formats = ['正文', '强调', '重点', '删除线'] as const
export const scopes = ['对方可阅', '仅供经办'] as const
export const copyRoles = ['主件', '附件', '其他'] as const
const storageKey = 'contract-review-desk:circulation:v1'
const maxIntakeSize = 256 * 1024

// 单次交接包的容量上限。同一交接批号可以分多次办理，但每一次单独下载、
// 交给收件人的交接包都不能超过这个上限。
export const dispatchCapacity = 2 * 1024 * 1024
export const maxDispatchSize = dispatchCapacity
export const dispatchLimit = dispatchCapacity

export type Format = (typeof formats)[number]
export type Scope = (typeof scopes)[number]
export type CopyRole = (typeof copyRoles)[number]
export type Section = { id: string; text: string; format: Format; scope: Scope }
export type Packet = {
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
  /** 同一合同的主件与核准附件共用这个标识；未填写时按合同编号归组。 */
  contractId?: string
  /** 主件、核准附件或其他材料。归档时按合同归组核对回执。 */
  role?: CopyRole
  /** 本次签发替代的旧签发编号，被替代件不再参与归档核对。 */
  supersedes?: string
}
export type Review = { packet: Packet; state: '待审阅' | '已签发' | '已退回'; reason: string }
export type Copy = {
  reference: string
  documentId: string
  revision: string
  counterparty: string
  sections: Section[]
  issuedAt: string
  contractId?: string
  role?: CopyRole
  supersedes?: string
}
export type Receipt = { reference: string; copyDigest: string; acknowledgedAt: string }
export type Delivery = {
  copy: Copy
  acknowledgedAt: string | null
  archivedAt: string | null
  receipt?: Receipt
  /** 已由后续版本替代的签发件，保留备查但不参与归档核对。 */
  supersededAt?: string | null
  supersededBy?: string
}
export type ReturnedEdit = { reference: string; copyDigest: string; sectionId: string; replacement: string }
export type ReplyRecord = { edit: ReturnedEdit; nextReference: string | null }
export type InstallmentStatus = '待确认' | '待复核' | '部分确认' | '已确认'
export type Installment = {
  sequence: number
  references: string[]
  bytes: number
  createdAt: string
  status?: InstallmentStatus
  /** 第二次办理超时后保留的待复核标记。 */
  reviewRequired?: boolean
  /** 凭实收证明确认到已达到范围的那一天。 */
  partialConfirmedAt?: string
  /** 全部有效回执到齐后确认的那一天。 */
  confirmedAt?: string
}
export type Dispatch = {
  id: string
  recipient: string
  references: string[]
  createdAt: string
  installments?: Installment[]
  updatedAt?: string
}
export type Docket = { reviews: Review[]; deliveries: Delivery[]; replies: ReplyRecord[]; dispatches: Dispatch[] }

export const samplePacket: Packet = {
  documentId: 'HT-041', revision: 'R1', counterparty: '北岭设备合作方',
  sections: [
    { id: 'delivery', text: '验收件周五 16 时交接', format: '重点', scope: '对方可阅' },
    { id: 'legal-note', text: '经办律师另行确认备用验收人', format: '强调', scope: '仅供经办' },
  ],
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw new Error(`${label}需要填写，且最多 ${maximum} 个字符`)
  }
  return value.trim()
}

function optionalText(value: unknown, label: string, maximum: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return text(value, label, maximum)
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`)
  return value as Record<string, unknown>
}

function editionId(value: unknown, label: string): string {
  const id = text(value, label, 48)
  if (!/^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/.test(id)) throw new Error(`${label}只能使用字母、数字、点、连字符和下划线`)
  return id
}

function optionalEdition(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return editionId(value, label)
}

function referenceValue(value: unknown, label: string): string {
  const raw = text(value, label, 120)
  const parts = raw.split('/')
  if (parts.length !== 2) throw new Error(`${label}应为“合同编号/材料版本”`)
  return `${editionId(parts[0], label)}/${editionId(parts[1], label)}`
}

function optionalReference(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return referenceValue(value, label)
}

function roleValue(value: unknown): CopyRole | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return copyRoles.find(candidate => candidate === value)
}

function parseDocument(input: string, label: string, maxSize = maxIntakeSize): Record<string, unknown> {
  if (new TextEncoder().encode(input).length > maxSize) {
    throw new Error(`${label}超过 ${maxSize / 1024} KiB`)
  }
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    throw new Error(`${label}需要使用 JSON 格式`)
  }
  return record(value, label)
}

export function readPacket(input: string): Packet {
  return parsePacket(parseDocument(input, '收件材料'))
}

function parsePacket(raw: Record<string, unknown>): Packet {
  if (!Array.isArray(raw.sections) || !raw.sections.length || raw.sections.length > 100) {
    throw new Error('材料需要包含 1 至 100 段内容')
  }
  const known = new Set<string>()
  const sections = raw.sections.map((value: unknown, index: number): Section => {
    const item = record(value, `第 ${index + 1} 段`)
    const id = editionId(item.id, '段落编号')
    if (known.has(id)) throw new Error(`段落编号重复：${id}`)
    known.add(id)
    const format = formats.find(candidate => candidate === item.format)
    const scope = scopes.find(candidate => candidate === item.scope)
    if (!format || !scope) throw new Error(`段落 ${id} 的格式或阅览范围无效`)
    return { id, format, scope, text: text(item.text, '段落正文', 2000) }
  })
  const documentId = editionId(raw.documentId, '合同编号')
  const revision = editionId(raw.revision, '材料版本')
  const suppliedRole = roleValue(raw.role ?? raw.copyRole ?? raw['材料角色'])
  if ((raw.role ?? raw.copyRole ?? raw['材料角色']) !== undefined && !suppliedRole) {
    throw new Error('材料角色只能是主件、附件或其他')
  }
  return {
    documentId,
    revision,
    counterparty: text(raw.counterparty, '交付对象', 120),
    sections,
    contractId: optionalEdition(raw.contractId ?? raw.contract ?? raw['合同标识'], '合同标识'),
    role: suppliedRole ?? '主件',
    supersedes: optionalReference(raw.supersedes ?? raw['替代签发编号'], '被替代签发编号'),
  }
}

export function packetKey(packet: Packet): string {
  return `${packet.documentId}/${packet.revision}`
}

export function counterpartySections(packet: Packet): Section[] {
  return packet.sections.filter(section => section.scope === '对方可阅')
}

export function contractKey(copy: Copy): string {
  return copy.contractId || copy.documentId
}

export function copyRole(copy: Copy): CopyRole {
  return copy.role || '主件'
}

export function loadDocket(storage: Storage): Docket {
  const saved = storage.getItem(storageKey)
  if (!saved) return { reviews: [], deliveries: [], replies: [], dispatches: [] }
  const docket = JSON.parse(saved) as Docket
  return {
    reviews: docket.reviews ?? [],
    deliveries: (docket.deliveries ?? []).map(delivery => ({
      ...delivery,
      supersededAt: delivery.supersededAt ?? null,
    })),
    replies: docket.replies ?? [],
    dispatches: (docket.dispatches ?? []).map(dispatch => ({
      ...dispatch,
      references: dispatch.references ?? [],
    })),
  }
}

export function updateDocket(storage: Storage, change: (current: Docket) => void): Docket {
  const current = loadDocket(storage)
  change(current)
  storage.setItem(storageKey, JSON.stringify(current))
  return current
}

export function register(docket: Docket, packet: Packet) {
  if (docket.reviews.some(review => packetKey(review.packet) === packetKey(packet))) {
    throw new Error('同一合同和版本已经登记，请打开原审阅记录')
  }
  docket.reviews.push({ packet, state: '待审阅', reason: '' })
}

export function issue(docket: Docket, key: string, date: string) {
  const review = pendingReview(docket, key)
  const { documentId, revision, counterparty } = review.packet
  const sections = counterpartySections(review.packet)
  if (!sections.length) throw new Error('材料没有可交付正文，无法签发')
  if (docket.deliveries.some(item => item.copy.reference === key)) {
    throw new Error('这份材料已经有签发件，不能重复签发')
  }
  const copy: Copy = {
    reference: key,
    documentId,
    revision,
    counterparty,
    sections,
    issuedAt: date,
    contractId: review.packet.contractId || documentId,
    role: review.packet.role || '主件',
    supersedes: review.packet.supersedes,
  }
  let replaced: Delivery | undefined
  if (copy.supersedes) {
    replaced = findDelivery(docket, copy.supersedes)
    if (replaced.supersededAt) throw new Error('被替代的签发件已经换过新版本')
    if (replaced.acknowledgedAt) throw new Error('被替代的签发件已经有收件回执，请另建补签材料')
    if (contractKey(replaced.copy) !== copy.contractId) throw new Error('被替代的签发件不属于同一合同')
    if (copyRole(replaced.copy) !== copy.role) throw new Error('被替代的签发件角色不一致')
  }
  if (docket.deliveries.some(item => item.archivedAt && item.copy.reference === copy.reference)) {
    throw new Error('该签发件已经归档')
  }
  docket.deliveries.push({ copy, acknowledgedAt: null, archivedAt: null })
  review.state = '已签发'
  if (replaced) {
    replaced.supersededAt = date
    replaced.supersededBy = copy.reference
    replaceInDispatches(docket, replaced.copy.reference, copy)
  }
}

export function returnForChange(docket: Docket, key: string, reason: string) {
  const review = pendingReview(docket, key)
  review.reason = text(reason, '退回原因', 1000)
  review.state = '已退回'
}

function pendingReview(docket: Docket, key: string): Review {
  const review = docket.reviews.find(item => packetKey(item.packet) === key)
  if (!review || review.state !== '待审阅') throw new Error('这份材料已办结，请重新打开记录核对')
  return review
}

export function acknowledge(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (delivery.supersededAt) throw new Error('该签发件已由新版本替代，旧件不能再登记签收')
  if (!delivery.acknowledgedAt) delivery.acknowledgedAt = date
  refreshInstallmentStatuses(docket)
}

export function archiveCopy(docket: Docket, reference: string, date: string) {
  const delivery = findDelivery(docket, reference)
  if (!delivery.acknowledgedAt) throw new Error('请先登记收件回执')
  const contractId = contractKey(delivery.copy)
  const status = contractArchiveStatus(docket, contractId)
  if (!status.ready) throw new Error(`该合同还有未签收的核准材料：${status.pending.join('、')}`)
  if (!delivery.supersededAt && !delivery.archivedAt) delivery.archivedAt = date
}

function findDelivery(docket: Docket, reference: string): Delivery {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  if (!delivery) throw new Error('请先选中要办理的签发件')
  return delivery
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new Error('签发或收件时间无效')
  }
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw new Error('签发或收件时间无效')
  return value
}

export function readCopy(input: string): Copy {
  const raw = parseDocument(input, '交付件')
  const { documentId, revision, counterparty, sections, contractId, role, supersedes } = parsePacket(raw)
  const reference = `${documentId}/${revision}`
  if (raw.reference !== reference || sections.some(section => section.scope !== '对方可阅')) {
    throw new Error('该文件无法作为交付件查阅')
  }
  return {
    reference,
    documentId,
    revision,
    counterparty,
    sections,
    issuedAt: timestamp(raw.issuedAt),
    contractId,
    role,
    supersedes,
  }
}

export async function makeReceipt(copy: Copy): Promise<Receipt> {
  return { reference: copy.reference, copyDigest: await copyDigest(copy), acknowledgedAt: new Date().toISOString() }
}

export async function verifyReceipt(input: string, copy: Copy): Promise<Receipt> {
  const raw = parseDocument(input, '收件回执')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('该回执与选中的签发件不匹配')
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  if (acknowledgedAt < copy.issuedAt) throw new Error('收件时间早于签发时间')
  return { reference: copy.reference, copyDigest: digest, acknowledgedAt }
}

async function copyDigest(copy: Copy): Promise<string> {
  const stable = readCopy(JSON.stringify(copy))
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export type ReceiptTrial = {
  reference: string
  matched: boolean
  superseded: boolean
  acknowledgedAt: string | null
  message: string
}

/**
 * 只核对、不落盘。用来分别试办旧附件与新附件的回执：旧附件的回执永远不会
 * 覆盖已经被后续版本替代的真实新回执。
 */
export async function trialReceipt(docket: Docket, input: string): Promise<ReceiptTrial> {
  const raw = parseDocument(input, '收件回执')
  const reference = referenceValue(raw.reference, '回执签发编号')
  const delivery = findDelivery(docket, reference)
  const superseded = !!delivery.supersededAt
  const acknowledgedAt = timestamp(raw.acknowledgedAt)
  let digest = ''
  try {
    digest = await copyDigest(delivery.copy)
  } catch {
    throw new Error('签发件内容无法核对，请检查交接包是否完整')
  }
  const matched = raw.copyDigest === digest
  if (superseded) {
    return {
      reference,
      matched: false,
      superseded: true,
      acknowledgedAt,
      message: `旧附件 ${reference} 已被 ${delivery.supersededBy ?? '后续版本'} 替代，旧回执不能覆盖真实新回执`,
    }
  }
  if (!matched) {
    return { reference, matched: false, superseded, acknowledgedAt, message: `该回执与签发件 ${reference} 不匹配` }
  }
  return { reference, matched: true, superseded, acknowledgedAt, message: `回执与签发件 ${reference} 一致，可登记签收` }
}

export function recordReceipt(docket: Docket, receipt: Receipt) {
  const delivery = findDelivery(docket, receipt.reference)
  if (delivery.supersededAt) throw new Error('该签发件已被后续附件替代，旧附件回执不能覆盖真实新回执')
  if (delivery.archivedAt) throw new Error('该签发件已经归档')
  if (delivery.receipt) {
    if (delivery.receipt.acknowledgedAt !== receipt.acknowledgedAt) throw new Error('该签发件已有收件回执')
    return
  }
  delivery.receipt = receipt
  delivery.acknowledgedAt = receipt.acknowledgedAt
  refreshInstallmentStatuses(docket)
}

function replyFields(copy: Copy, sectionId: unknown, replacement: unknown) {
  const id = editionId(sectionId, '回传段落')
  if (!copy.sections.some(section => section.id === id)) throw new Error('签发件里没有这个段落')
  return { sectionId: id, replacement: text(replacement, '拟改正文', 2000) }
}

export async function makeReturnedEdit(copy: Copy, sectionId: string, replacement: string): Promise<ReturnedEdit> {
  const fields = replyFields(copy, sectionId, replacement)
  return { reference: copy.reference, copyDigest: await copyDigest(copy), ...fields }
}

export async function verifyReturnedEdit(input: string, copy: Copy): Promise<ReturnedEdit> {
  const raw = parseDocument(input, '修订回传')
  const digest = await copyDigest(copy)
  if (raw.reference !== copy.reference || raw.copyDigest !== digest) throw new Error('修订回传与选中的签发件不匹配')
  return { reference: copy.reference, copyDigest: digest, ...replyFields(copy, raw.sectionId, raw.replacement) }
}

export function saveReturnedEdit(docket: Docket, edit: ReturnedEdit) {
  findDelivery(docket, edit.reference)
  const same = docket.replies.some(({ edit: known }) =>
    known.reference === edit.reference && known.sectionId === edit.sectionId && known.replacement === edit.replacement,
  )
  if (!same) docket.replies.push({ edit, nextReference: null })
}

export function createRevisedPacket(docket: Docket, edit: ReturnedEdit, version: string): string {
  const candidate = docket.replies.find(item => item.edit.reference === edit.reference &&
    item.edit.sectionId === edit.sectionId && item.edit.replacement === edit.replacement)
  if (!candidate) throw new Error('请先登记修订回传')
  if (candidate.nextReference) return candidate.nextReference
  const original = docket.reviews.find(item => packetKey(item.packet) === edit.reference)
  if (!original || original.state !== '已签发') throw new Error('签发原件无法找到')
  const packet: Packet = {
    ...original.packet,
    revision: editionId(version, '后续材料版本'),
    sections: original.packet.sections.map(section => section.id === edit.sectionId && section.scope === '对方可阅'
      ? { ...section, text: edit.replacement }
      : section),
  }
  register(docket, packet)
  const key = packetKey(packet)
  candidate.nextReference = key
  return key
}

// ────────────────────────────────────────────────────────
// 交接批次：同一批号可分多次交接，每次单独核对范围与容量
// ────────────────────────────────────────────────────────

export type DispatchFile = { batch: string; recipient: string; copies: Copy[]; sequence?: number; bytes?: number }
export type CapacityReport = {
  batch: string
  sequence: number | null
  references: string[]
  bytes: number
  limit: number
  remaining: number
  ok: boolean
}

function packageBody(batch: string, recipient: string, copies: Copy[], sequence?: number): DispatchFile {
  const body: DispatchFile = { batch, recipient, copies }
  if (sequence !== undefined) body.sequence = sequence
  return body
}

function measurePackage(batch: string, recipient: string, copies: Copy[], sequence?: number): number {
  return new TextEncoder().encode(JSON.stringify(packageBody(batch, recipient, copies, sequence), null, 2)).length
}

function ensureCopyDeliverable(delivery: Delivery) {
  if (delivery.supersededAt) throw new Error(`签发件 ${delivery.copy.reference} 已被后续版本替代，不能再交出`)
  if (delivery.archivedAt) throw new Error(`签发件 ${delivery.copy.reference} 已经归档，不能再交出`)
  if (delivery.acknowledgedAt || delivery.receipt) {
    throw new Error(`签发件 ${delivery.copy.reference} 已经有收件回执，不能重复交出`)
  }
}

/** 把一次选择的签发件按 2 MiB 上限切成若干次交接，保持原顺序。 */
function packInstallments(batch: string, recipient: string, copies: Copy[]): Copy[][] {
  // 实际下载的交接包还带交接次数，按最大位数预留，避免切分后超限。
  const sizeOf = (group: Copy[]) => measurePackage(batch, recipient, group, 999999)
  const groups: Copy[][] = []
  let current: Copy[] = []
  for (const copy of copies) {
    const candidate = [...current, copy]
    if (sizeOf(candidate) <= dispatchCapacity) {
      current = candidate
      continue
    }
    if (!current.length) throw new Error(`签发件 ${copy.reference} 单独一份就超过 2 MiB，请先拆分正文`)
    groups.push(current)
    current = [copy]
    if (sizeOf(current) > dispatchCapacity) {
      throw new Error(`签发件 ${copy.reference} 单独一份就超过 2 MiB，请先拆分正文`)
    }
  }
  if (current.length) groups.push(current)
  return groups
}

function ensureInstallments(docket: Docket, dispatch: Dispatch): Installment[] {
  if (!dispatch.installments) dispatch.installments = []
  if (!dispatch.installments.length && dispatch.references.length) {
    const copies = dispatch.references.map(reference => findDelivery(docket, reference).copy)
    dispatch.installments.push({
      sequence: 1,
      references: [...dispatch.references],
      bytes: measurePackage(dispatch.id, dispatch.recipient, copies),
      createdAt: dispatch.createdAt,
    })
  }
  return dispatch.installments
}

function refreshDispatch(docket: Docket, dispatch: Dispatch) {
  const installments = ensureInstallments(docket, dispatch)
  dispatch.references = [...new Set(installments.flatMap(item => item.references))]
  dispatch.updatedAt = new Date().toISOString()
  refreshInstallmentStatuses(docket)
}

function refreshInstallmentStatuses(docket: Docket) {
  for (const dispatch of docket.dispatches) {
    for (const installment of dispatch.installments ?? []) {
      installment.status = installmentStatus(docket, installment)
    }
  }
}

function requiredReferences(docket: Docket, references: string[]): string[] {
  return references.filter(reference => {
    const delivery = docket.deliveries.find(item => item.copy.reference === reference)
    return !!delivery && !delivery.supersededAt
  })
}

function receivedReferences(docket: Docket, references: string[]): string[] {
  return references.filter(reference => {
    const delivery = docket.deliveries.find(item => item.copy.reference === reference)
    return !!delivery && !delivery.supersededAt && !!delivery.receipt
  })
}

function installmentStatus(docket: Docket, installment: Installment): InstallmentStatus {
  const required = requiredReferences(docket, installment.references)
  const received = receivedReferences(docket, installment.references)
  if (!required.length || received.length === required.length) return '已确认'
  if (installment.reviewRequired) return '待复核'
  if (received.length) return '部分确认'
  return '待确认'
}

export function installmentsFor(docket: Docket, dispatch: Dispatch): Installment[] {
  const installments = ensureInstallments(docket, dispatch)
  for (const installment of installments) installment.status = installmentStatus(docket, installment)
  return installments
}

export function capacityReport(docket: Docket, id: string, sequence: number | null = null): CapacityReport {
  const dispatch = findDispatch(docket, id)
  let copies: Copy[]
  let selected: number | null = sequence
  if (sequence === null) {
    copies = dispatch.references.map(reference => findDelivery(docket, reference).copy)
    selected = null
  } else {
    const installment = ensureInstallments(docket, dispatch).find(item => item.sequence === sequence)
    if (!installment) throw new Error('交接批次里没有这一次交接')
    copies = installment.references.map(reference => findDelivery(docket, reference).copy)
  }
  const bytes = measurePackage(dispatch.id, dispatch.recipient, copies, selected ?? undefined)
  return {
    batch: dispatch.id,
    sequence: selected,
    references: copies.map(copy => copy.reference),
    bytes,
    limit: dispatchCapacity,
    remaining: dispatchCapacity - bytes,
    ok: bytes <= dispatchCapacity,
  }
}

function findDispatch(docket: Docket, id: string): Dispatch {
  const dispatch = docket.dispatches.find(item => item.id === id)
  if (!dispatch) throw new Error('交接批次不存在')
  return dispatch
}

function replaceInDispatches(docket: Docket, oldReference: string, nextCopy: Copy) {
  for (const dispatch of docket.dispatches) {
    for (const installment of dispatch.installments ?? []) {
      const index = installment.references.indexOf(oldReference)
      if (index < 0) continue
      const references = [...installment.references]
      references[index] = nextCopy.reference
      const unique = [...new Set(references)]
      const copies = unique.map(reference => findDelivery(docket, reference).copy)
      const bytes = measurePackage(dispatch.id, dispatch.recipient, copies, installment.sequence)
      if (bytes > dispatchCapacity) {
        throw new Error('新附件会让这一次交接超过 2 MiB，请先拆分附件或另开交接批号')
      }
      installment.references = unique
      installment.bytes = bytes
    }
    refreshDispatch(docket, dispatch)
  }
}

export type DispatchPlan = {
  recipient: string
  additions: Copy[]
  groups: { references: string[]; bytes: number }[]
  existing: boolean
}

/**
 * 只计算、不落盘：一次选择会被拆成几次交接、每次多少字节。
 * 续办同一批号时只计算尚未交出的新增件。
 */
export function planDispatch(docket: Docket, id: string, references: string[]): DispatchPlan {
  id = editionId(id, '交接批号')
  if (!references.length || references.length > 20) throw new Error('请选择 1 至 20 份签发件')
  const copies = [...new Set(references)].map(reference => findDelivery(docket, reference).copy)
  const recipient = copies[0].counterparty
  if (copies.some(copy => copy.counterparty !== recipient)) throw new Error('请将不同交付对象分开交接')
  const dispatch = docket.dispatches.find(item => item.id === id)
  if (dispatch && dispatch.recipient !== recipient) throw new Error('同一交接批号只能交给同一个交付对象')
  const known = new Set(dispatch?.references ?? [])
  const additions = copies.filter(copy => !known.has(copy.reference))
  if (!additions.length) throw new Error('所选签发件都已经在这个交接批号内，请打开批次续办')
  let sequence = Math.max(0, ...(dispatch?.installments ?? []).map(item => item.sequence))
  return {
    recipient,
    additions,
    existing: !!dispatch,
    groups: packInstallments(id, recipient, additions).map(group => ({
      references: group.map(copy => copy.reference),
      bytes: measurePackage(id, recipient, group, ++sequence),
    })),
  }
}

export function registerDispatch(docket: Docket, id: string, references: string[], date: string): Dispatch {
  id = editionId(id, '交接批号')
  const plan = planDispatch(docket, id, references)
  let dispatch = docket.dispatches.find(item => item.id === id)
  if (!dispatch) {
    dispatch = { id, recipient: plan.recipient, references: [], createdAt: date, installments: [] }
    docket.dispatches.push(dispatch)
  }
  const installments = ensureInstallments(docket, dispatch)
  if (dispatch.references.length + plan.additions.length > 20) {
    throw new Error('同一交接批号最多登记 20 份签发件')
  }
  for (const copy of plan.additions) ensureCopyDeliverable(findDelivery(docket, copy.reference))

  const groups = packInstallments(id, plan.recipient, plan.additions)
  let sequence = Math.max(0, ...installments.map(item => item.sequence))
  for (const group of groups) {
    sequence += 1
    const bytes = measurePackage(id, plan.recipient, group, sequence)
    installments.push({
      sequence,
      references: group.map(copy => copy.reference),
      bytes,
      createdAt: date,
      status: '待确认',
    })
  }
  refreshDispatch(docket, dispatch)
  return dispatch
}

export function downloadDispatch(docket: Docket, id: string) {
  const dispatch = findDispatch(docket, id)
  const installments = ensureInstallments(docket, dispatch)
  if (installments.length > 1) throw new Error('该交接批次分多次交接，请选择单次交接包下载')
  downloadInstallment(docket, id, installments[0].sequence)
}

export function downloadInstallment(docket: Docket, id: string, sequence: number) {
  const file = dispatchPackageFor(docket, id, sequence)
  downloadJson(file, `${id}-${sequence}-dispatch.json`)
}

/**
 * 生成某一次交接实际可交出的交接包：已经签收的主件、已被替代的旧件都不会
 * 再次进入交接包，避免把已收件重复交出去。
 */
export function dispatchPackageFor(docket: Docket, id: string, sequence: number): DispatchFile {
  const dispatch = findDispatch(docket, id)
  const installment = ensureInstallments(docket, dispatch).find(item => item.sequence === sequence)
  if (!installment) throw new Error('交接批次里没有这一次交接')
  const remaining = installment.references.filter(reference => {
    const delivery = findDelivery(docket, reference)
    return !delivery.supersededAt && !delivery.acknowledgedAt && !delivery.receipt
  })
  if (!remaining.length) throw new Error('这一次交接的签发件都已签收，无需再下载交接包')
  const copies = remaining.map(reference => findDelivery(docket, reference).copy)
  const bytes = measurePackage(id, dispatch.recipient, copies, sequence)
  if (bytes > dispatchCapacity) throw new Error('这一次交接超过 2 MiB，请重新拆分')
  return packageBody(id, dispatch.recipient, copies, sequence)
}

export function readDispatchFile(input: string): DispatchFile {
  const raw = parseDocument(input, '合同交接包', dispatchCapacity)
  const batch = editionId(raw.batch, '交接批号')
  const recipient = text(raw.recipient, '交付对象', 120)
  if (!Array.isArray(raw.copies) || !raw.copies.length || raw.copies.length > 20) throw new Error('交接包需要包含 1 至 20 份签发件')
  const copies = raw.copies.map(value => readCopy(JSON.stringify(value)))
  if (new Set(copies.map(copy => copy.reference)).size !== copies.length || copies.some(copy => copy.counterparty !== recipient)) {
    throw new Error('交接包内的签发件重复或交付对象不一致')
  }
  const sequence = raw.sequence === undefined ? undefined : Number(raw.sequence)
  if (sequence !== undefined && (!Number.isInteger(sequence) || sequence < 1)) throw new Error('交接次数无效')
  return { batch, recipient, copies, ...(sequence === undefined ? {} : { sequence }) }
}

// ────────────────────────────────────────────────────────
// 交接续办：待确认 / 待复核 / 部分确认 / 确认与附件补交
// ────────────────────────────────────────────────────────

function findInstallment(docket: Docket, id: string, sequence: number): { dispatch: Dispatch; installment: Installment } {
  const dispatch = findDispatch(docket, id)
  const installment = ensureInstallments(docket, dispatch).find(item => item.sequence === sequence)
  if (!installment) throw new Error('交接批次里没有这一次交接')
  return { dispatch, installment }
}

/** 把超时未确认的第二次办理保留为待复核，不改变已发范围。 */
export function markInstallmentForReview(docket: Docket, id: string, sequence: number) {
  const { dispatch, installment } = findInstallment(docket, id, sequence)
  installment.reviewRequired = true
  refreshDispatch(docket, dispatch)
  return installment
}

/** 凭实收证明只确认已经签收的部分，未签收的仍留在原次待补交。 */
export function confirmInstallmentPartially(docket: Docket, id: string, sequence: number, date: string) {
  const { dispatch, installment } = findInstallment(docket, id, sequence)
  const received = receivedReferences(docket, installment.references)
  const pending = requiredReferences(docket, installment.references).filter(reference => !received.includes(reference))
  if (!received.length) throw new Error('这一次交接还没有可确认的收件回执')
  if (!pending.length) return confirmInstallment(docket, id, sequence, date)
  installment.reviewRequired = false
  installment.partialConfirmedAt = date
  installment.status = '部分确认'
  refreshDispatch(docket, dispatch)
  return installment
}

// 同义命名，便于页面和外部脚本按“凭实收证明”调用。
export const confirmByReceiptProof = confirmInstallmentPartially

/** 全部有效回执到齐后确认这一次交接；superseded 的旧附件不再参与核对。 */
export function confirmInstallment(docket: Docket, id: string, sequence: number, date: string) {
  const { dispatch, installment } = findInstallment(docket, id, sequence)
  const required = requiredReferences(docket, installment.references)
  const received = new Set(receivedReferences(docket, installment.references))
  const pending = required.filter(reference => !received.has(reference))
  if (pending.length) throw new Error(`这一次交接还有 ${pending.length} 份未登记有效回执：${pending.join('、')}`)
  installment.reviewRequired = false
  installment.confirmedAt = date
  installment.status = '已确认'
  refreshDispatch(docket, dispatch)
  return installment
}

/**
 * 从同一批尚未交出的签发件另开一次附件补交。已经签收的主件不会再次进入
 * 新的一次交接；传入已签收件会直接拒绝。
 */
export function openSupplementaryInstallment(
  docket: Docket,
  id: string,
  references: string[] | undefined,
  date: string,
): Installment {
  const dispatch = findDispatch(docket, id)
  const installments = ensureInstallments(docket, dispatch)
  let source: Installment | undefined
  let moving = references ? [...new Set(references)] : []
  if (!moving.length) {
    source = [...installments].reverse().find(item => installmentStatus(docket, item) !== '已确认')
    if (!source) throw new Error('该交接批次已经没有需要补交的材料')
    moving = requiredReferences(docket, source.references)
      .filter(reference => !receivedReferences(docket, [reference]).length)
  } else {
    source = installments.find(item => moving.every(reference => item.references.includes(reference)))
  }
  if (!moving.length) throw new Error('没有尚未签收的签发件可以补交')
  if (moving.length > 20) throw new Error('单次补交最多 20 份签发件')
  for (const reference of moving) {
    if (!dispatch.references.includes(reference) && !source?.references.includes(reference)) {
      throw new Error(`签发件 ${reference} 不属于这个交接批次`)
    }
    const delivery = findDelivery(docket, reference)
    if (delivery.supersededAt) throw new Error(`签发件 ${reference} 已被后续版本替代，请用新附件补交`)
    if (delivery.acknowledgedAt || delivery.receipt) {
      throw new Error(`签发件 ${reference} 已经签收，不能重新交出`)
    }
  }
  const copies = moving.map(reference => findDelivery(docket, reference).copy)
  const sequence = Math.max(0, ...installments.map(item => item.sequence)) + 1
  const bytes = measurePackage(id, dispatch.recipient, copies, sequence)
  if (bytes > dispatchCapacity) throw new Error('补交的附件超过 2 MiB，请拆成多次补交')
  const installment: Installment = {
    sequence,
    references: moving,
    bytes,
    createdAt: date,
    status: '待确认',
  }
  if (source && !references) {
    // 自动摘出：未签收件从原次移入补交次，原次按实收情况重新核对状态。
    const remaining = source.references.filter(reference => !moving.includes(reference))
    const sourceCopies = remaining.map(reference => findDelivery(docket, reference).copy)
    source.references = remaining
    source.bytes = sourceCopies.length ? measurePackage(id, dispatch.recipient, sourceCopies, source.sequence) : 0
    const sourceRequired = requiredReferences(docket, remaining)
    const sourceReceived = receivedReferences(docket, remaining)
    if (!sourceRequired.length || sourceReceived.length === sourceRequired.length) source.status = '已确认'
    else if (sourceReceived.length) source.status = '部分确认'
    else source.status = '待确认'
    source.reviewRequired = false
  }
  installments.push(installment)
  refreshDispatch(docket, dispatch)
  return installment
}

// 便于按业务叫法调用。
export const openAttachmentSupplement = openSupplementaryInstallment
export const supplementInstallment = openSupplementaryInstallment

// ────────────────────────────────────────────────────────
// 归档台：按合同核对主件与核准附件，逐合同结案
// ────────────────────────────────────────────────────────

export type ContractArchiveStatus = {
  contractId: string
  ready: boolean
  pending: string[]
  copies: {
    reference: string
    role: CopyRole
    acknowledgedAt: string | null
    archivedAt: string | null
    superseded: boolean
    receipt: boolean
  }[]
}

export function contractArchiveStatus(docket: Docket, contractId: string): ContractArchiveStatus {
  const deliveries = docket.deliveries.filter(item => contractKey(item.copy) === contractId)
  const active = deliveries.filter(item => !item.supersededAt)
  const pending = active.filter(item => !item.receipt).map(item => item.copy.reference)
  return {
    contractId,
    ready: active.length > 0 && pending.length === 0,
    pending,
    copies: deliveries.map(item => ({
      reference: item.copy.reference,
      role: copyRole(item.copy),
      acknowledgedAt: item.acknowledgedAt,
      archivedAt: item.archivedAt,
      superseded: !!item.supersededAt,
      receipt: !!item.receipt,
    })),
  }
}

export function contractIds(docket: Docket): string[] {
  return [...new Set(docket.deliveries.map(item => contractKey(item.copy)))]
}

/** 只试办、不落盘：返回该合同归档还缺哪些有效回执。 */
export function trialArchiveContract(docket: Docket, contractId: string): ContractArchiveStatus & { message: string } {
  const status = contractArchiveStatus(docket, contractId)
  const message = status.ready
    ? `合同 ${contractId} 的主件与核准附件都已签收，可以归档`
    : `合同 ${contractId} 还不能归档，等待有效回执：${status.pending.join('、') || '无有效签发件'}`
  return { ...status, message }
}

export function archiveContract(docket: Docket, contractId: string, date: string) {
  const status = contractArchiveStatus(docket, contractId)
  if (!status.ready) {
    throw new Error(`合同 ${contractId} 还不能归档，等待有效回执：${status.pending.join('、') || '无有效签发件'}`)
  }
  for (const delivery of docket.deliveries) {
    if (contractKey(delivery.copy) !== contractId || delivery.supersededAt) continue
    if (!delivery.archivedAt) delivery.archivedAt = date
  }
  return contractArchiveStatus(docket, contractId)
}

export function downloadJson(value: Copy | Receipt | ReturnedEdit | DispatchFile, filename: string) {
  const body = JSON.stringify(value, null, 2)
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.download = filename
  anchor.href = url
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadCopy(copy: Copy) {
  downloadJson(copy, `${copy.documentId}-${copy.revision}.json`)
}

