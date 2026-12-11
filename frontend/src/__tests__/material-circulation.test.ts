// @ts-nocheck
/**
 * 合同材料交接：超限改按次交接、待确认/待复核续办、附件补交与分合同归档。
 *
 * 验收场景：
 *   - 10 份各约 216 KiB 的交付件一起登记，自动拆成两次交接，每次都 ≤ 2 MiB；
 *   - 8 份仍是一次交接；
 *   - 第二次交接超时：主件已签收、附件待重新核准，保留待确认清单；
 *   - 凭主件实收证明部分确认原次，再从同一批补交未交出的附件；
 *   - 也可保留第二次待复核，先收主件回执，再由同次交接确认主件和新的附件；
 *   - 两种情况都不得把已收件的主件重新交出；
 *   - 附件缺证期间其他合同照常结案，该合同必须等有效附件回执；
 *   - 补签后的新旧附件分别试办，旧附件回执不能覆盖真实新回执；
 *   - 查验页内容只含实际获准的段落与格式。
 */

import { describe, it, expect } from 'vitest'
import {
  archiveContract,
  capacityReport,
  confirmInstallment,
  confirmInstallmentPartially,
  contractArchiveStatus,
  dispatchCapacity,
  dispatchPackageFor,
  installmentsFor,
  issue,
  loadDocket,
  makeReceipt,
  markInstallmentForReview,
  openSupplementaryInstallment,
  packetKey,
  planDispatch,
  readCopy,
  readDispatchFile,
  readPacket,
  recordReceipt,
  register,
  registerDispatch,
  trialArchiveContract,
  trialReceipt,
  verifyReceipt,
} from '@/domain/material-circulation'

const DAY = 24 * 60 * 60 * 1000
const ISSUE_AT = '2026-12-01T00:00:00.000Z'
const RECEIVED_AT = '2026-12-02T00:00:00.000Z'

let clock = 0
function nextTime(): string {
  clock += 1
  return new Date(Date.parse('2026-12-03T00:00:00.000Z') + clock * DAY).toISOString()
}

/** 约 216 KiB 的可交付正文（UTF-8 中文每字 3 字节，单段上限 2000 字）。 */
function largePacket(documentId, { revision = 'R1', contractId, role = '主件', supersedes } = {}) {
  const sections = Array.from({ length: 40 }, (_, index) => ({
    id: `body-${index + 1}`,
    text: `第${index + 1}段`.padEnd(2000, '甲乙双方确认验收与付款安排。'),
    format: index === 0 ? '重点' : '正文',
    scope: '对方可阅',
  }))
  sections.push({ id: 'internal', text: '经办内部备注不应出现在交付件中', format: '强调', scope: '仅供经办' })
  return readPacket(JSON.stringify({
    documentId,
    revision,
    counterparty: '北岭设备合作方',
    contractId: contractId ?? documentId,
    role,
    supersedes,
    sections,
  }, null, 2))
}

function issuePacket(docket, packet, at = ISSUE_AT) {
  const key = packetKey(packet)
  register(docket, packet)
  issue(docket, key, at)
  return key
}

function receiptFor(docket, reference, at) {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  return makeReceiptAt(delivery.copy, at)
}

async function makeReceiptAt(copy, at) {
  // 直接用领域函数生成回执，确保与交付件摘要一致。
  const delivery = { copy: readCopy(JSON.stringify(copy)) }
  return makeReceipt(delivery.copy).then(receipt => ({ ...receipt, acknowledgedAt: at }))
}

let docket
let references

function buildTenCopies() {
  docket = { reviews: [], deliveries: [], replies: [], dispatches: [] }
  references = []
  for (let index = 1; index <= 8; index += 1) {
    references.push(issuePacket(docket, largePacket(`HT-10${index}`)))
  }
  references.push(issuePacket(docket, largePacket('HT-200', { role: '主件' })))
  references.push(issuePacket(docket, largePacket('HT-200', { revision: 'ATT', role: '附件' })))
  return references
}

describe('交接包容量：同一批号按次交接', () => {
  it('10 份约 216 KiB 的交付件分两次登记，每次都 ≤ 2 MiB', () => {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-10', references, ISSUE_AT)
    const installments = installmentsFor(docket, dispatch)
    expect(installments).toHaveLength(2)
    expect(installments[0].references).toHaveLength(8)
    expect(installments[1].references).toHaveLength(2)
    for (const installment of installments) {
      expect(installment.bytes).toBeLessThanOrEqual(dispatchCapacity)
    }
    expect(dispatch.references).toHaveLength(10)
  })

  it('8 份仍是一次交接', () => {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-8', references.slice(0, 8), ISSUE_AT)
    expect(installmentsFor(docket, dispatch)).toHaveLength(1)
    expect(installmentsFor(docket, dispatch)[0].bytes).toBeLessThanOrEqual(dispatchCapacity)
  })

  it('每次都能核对实发范围与容量上限', () => {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-CAP', references, ISSUE_AT)
    const second = capacityReport(docket, dispatch.id, 2)
    expect(second.references).toEqual([references[8], references[9]])
    expect(second.limit).toBe(dispatchCapacity)
    expect(second.ok).toBe(true)
    expect(second.bytes).toBeLessThanOrEqual(dispatchCapacity)
    expect(second.remaining).toBeGreaterThanOrEqual(0)
  })

  it('同一批号续办只交出尚未交出的新增件，已交件不重复', () => {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-ADD', references.slice(0, 8), ISSUE_AT)
    const continuation = registerDispatch(docket, 'BATCH-ADD', references.slice(8), ISSUE_AT)
    const installments = installmentsFor(docket, continuation)
    expect(installments).toHaveLength(2)
    expect(installments[1].references).toEqual([references[8], references[9]])
    expect(() => registerDispatch(docket, 'BATCH-ADD', references.slice(0, 8), ISSUE_AT)).toThrow()
    expect(dispatch.references).toHaveLength(10)
  })

  it('单次交接包下载与收件端读取都受 2 MiB 约束', () => {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-DL', references, ISSUE_AT)
    const second = dispatchPackageFor(docket, dispatch.id, 2)
    expect(second.sequence).toBe(2)
    expect(second.copies.map(copy => copy.reference)).toEqual([references[8], references[9]])
    expect(() => dispatchPackageFor(docket, dispatch.id, 99)).toThrow()
    expect(() => readDispatchFile(JSON.stringify(second))).not.toThrow()
    // 超过 2 MiB 的交接包在收件端直接拒绝。
    const oversized = JSON.stringify({
      batch: dispatch.id,
      recipient: dispatch.recipient,
      copies: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(index => docket.deliveries[index - 1].copy),
    }, null, 2)
    expect(() => readDispatchFile(oversized)).toThrow(/超过 2048 KiB/)
  })
})

describe('第二次交接超时：主件已收、附件待核准', () => {
  async function timedOutSecondBatch() {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-TO', references, ISSUE_AT)
    const main = references[8]
    const attachment = references[9]
    // 收件人实际取得主件并回执；附件还在重新核准，第二次办理保留待确认。
    const mainReceipt = await receiptFor(docket, main, RECEIVED_AT)
    recordReceipt(docket, mainReceipt)
    const installments = installmentsFor(docket, dispatch)
    expect(installments[1].references).toEqual([main, attachment])
    expect(installments[1].status).toBe('部分确认')
    return { dispatch, main, attachment, mainReceipt }
  }

  it('主件回执只确认到实际收到的主件，附件仍在原次待补交', async () => {
    const { dispatch, attachment } = await timedOutSecondBatch()
    const second = installmentsFor(docket, dispatch)[1]
    expect(second.status).toBe('部分确认')
    expect(second.references).toEqual([references[8], attachment])
  })

  it('路线一：凭主件实收证明部分确认，再从同一批补交附件，主件不重发', async () => {
    const { dispatch, main, attachment } = await timedOutSecondBatch()
    confirmInstallmentPartially(docket, dispatch.id, 2, nextTime())
    const supplemental = openSupplementaryInstallment(docket, dispatch.id, [attachment], nextTime())
    expect(supplemental.references).toEqual([attachment])
    expect(supplemental.references).not.toContain(main)
    // 已签收主件再次指定补交会被拒绝。
    expect(() => openSupplementaryInstallment(docket, dispatch.id, [main], nextTime())).toThrow()
    expect(supplemental.bytes).toBeGreaterThan(0)
    expect(supplemental.bytes).toBeLessThanOrEqual(dispatchCapacity)
    const attachmentReceipt = await receiptFor(docket, attachment, '2026-12-10T00:00:00.000Z')
    recordReceipt(docket, attachmentReceipt)
    confirmInstallment(docket, dispatch.id, supplemental.sequence, nextTime())
    expect(installmentsFor(docket, dispatch).find(item => item.sequence === supplemental.sequence).status).toBe('已确认')
  })

  it('路线二：保留第二次待复核，先收主件回执，再由同次交接确认主件与新附件', async () => {
    const { dispatch, mainReceipt } = await timedOutSecondBatch()
    markInstallmentForReview(docket, dispatch.id, 2)
    expect(installmentsFor(docket, dispatch)[1].status).toBe('待复核')
    // 先收存真实主件回执（重复登记同回执不报错）。
    recordReceipt(docket, mainReceipt)
    const attachment = references[9]
    // 新附件补签后替代旧附件。
    const reissued = issuePacket(
      docket,
      largePacket('HT-200', { revision: 'ATT2', role: '附件', supersedes: attachment }),
      '2026-12-08T00:00:00.000Z',
    )
    expect(reissued).toBe('HT-200/ATT2')
    const replacementReceipt = await receiptFor(docket, reissued, '2026-12-09T00:00:00.000Z')
    recordReceipt(docket, replacementReceipt)
    confirmInstallment(docket, dispatch.id, 2, nextTime())
    const second = installmentsFor(docket, dispatch)[1]
    // 旧附件被替代后不再参与核对，第二次交接凭主件与新附件回执确认。
    expect(second.references).toContain(mainReceipt.reference)
    expect(second.status).toBe('已确认')
    // 已收件的主件自始至终只有一份签发件。
    expect(docket.deliveries.filter(item => item.copy.reference === references[8])).toHaveLength(1)
  })
})

describe('归档台逐合同结案', () => {
  async function settledExcludingAttachment() {
    buildTenCopies()
    const dispatch = registerDispatch(docket, 'BATCH-ARC', references, ISSUE_AT)
    const main = references[8]
    const attachment = references[9]
    for (let index = 1; index <= 8; index += 1) {
      recordReceipt(docket, await receiptFor(docket, references[index - 1], RECEIVED_AT))
    }
    recordReceipt(docket, await receiptFor(docket, main, RECEIVED_AT))
    return { dispatch, main, attachment }
  }

  it('附件缺证期间其他合同照常结案，该合同等有效附件回执', async () => {
    const { main, attachment } = await settledExcludingAttachment()
    for (let index = 1; index <= 8; index += 1) {
      const result = archiveContract(docket, `HT-10${index}`, nextTime())
      expect(result.ready).toBe(true)
    }
    const contract = contractArchiveStatus(docket, 'HT-200')
    expect(contract.ready).toBe(false)
    expect(contract.pending).toEqual([attachment])
    expect(() => archiveContract(docket, 'HT-200', nextTime())).toThrow(/有效回执/)
    expect(main).not.toBe(attachment)
    expect(trialArchiveContract(docket, 'HT-200').ready).toBe(false)
  })

  it('主件与核准附件都实际签收后该合同才能归档', async () => {
    const { attachment } = await settledExcludingAttachment()
    recordReceipt(docket, await receiptFor(docket, attachment, '2026-12-11T00:00:00.000Z'))
    const result = archiveContract(docket, 'HT-200', nextTime())
    expect(result.ready).toBe(true)
    expect(result.copies.filter(copy => !copy.superseded).every(copy => copy.archivedAt)).toBe(true)
  })

  it('旧附件回执不能覆盖真实新回执，归档只认新附件', async () => {
    const { attachment } = await settledExcludingAttachment()
    const reissued = issuePacket(
      docket,
      largePacket('HT-200', { revision: 'ATT2', role: '附件', supersedes: attachment }),
      '2026-12-08T00:00:00.000Z',
    )
    const oldDelivery = docket.deliveries.find(item => item.copy.reference === attachment)
    expect(oldDelivery.supersededAt).toBeTruthy()
    // 分别试办：旧附件回执被判无效，新附件回执有效。
    const oldReceiptBody = JSON.stringify(await makeReceiptAt(oldDelivery.copy, '2026-12-10T00:00:00.000Z'))
    const oldTrial = await trialReceipt(docket, oldReceiptBody)
    expect(oldTrial.matched).toBe(false)
    expect(oldTrial.superseded).toBe(true)
    const newReceipt = await receiptFor(docket, reissued, '2026-12-10T00:00:00.000Z')
    const newTrial = await trialReceipt(docket, JSON.stringify(newReceipt))
    expect(newTrial.matched).toBe(true)
    // 旧回执无法登记，也不能把新回执覆盖掉。
    expect(() => recordReceipt(docket, { ...newReceipt, reference: attachment })).toThrow()
    recordReceipt(docket, newReceipt)
    confirmInstallment(docket, 'BATCH-ARC', 2, nextTime())
    const result = archiveContract(docket, 'HT-200', nextTime())
    expect(result.ready).toBe(true)
  })
})

describe('查验页只显示实际获准的交阅内容', () => {
  it('交付件只保留“对方可阅”段落并保留重点格式', () => {
    const packet = readPacket(JSON.stringify({
      documentId: 'HT-900',
      revision: 'R1',
      counterparty: '北岭设备合作方',
      sections: [
        { id: 'public', text: '公开条目', format: '重点', scope: '对方可阅' },
        { id: 'private', text: '已收窄的说明', format: '正文', scope: '仅供经办' },
      ],
    }))
    const local = { reviews: [], deliveries: [], replies: [], dispatches: [] }
    const issued = issuePacket(local, packet)
    const delivery = local.deliveries.find(item => item.copy.reference === issued)
    const opened = readCopy(JSON.stringify(delivery.copy))
    expect(opened.sections.map(section => section.id)).toEqual(['public'])
    expect(opened.sections[0].format).toBe('重点')
    expect(JSON.stringify(opened)).not.toContain('已收窄的说明')
    expect(local.dispatches).toHaveLength(0)
  })
})

describe('回执校验', () => {
  it('回执必须对应同一份正文', async () => {
    buildTenCopies()
    const delivery = docket.deliveries[0]
    const receipt = await makeReceiptAt(delivery.copy, RECEIVED_AT)
    const verified = await verifyReceipt(JSON.stringify(receipt), delivery.copy)
    expect(verified.reference).toBe(delivery.copy.reference)
    const other = docket.deliveries[1].copy
    await expect(verifyReceipt(JSON.stringify(receipt), other)).rejects.toThrow(/不匹配/)
  })

  it('本地台账可重复读取且保留交接分次记录', () => {
    buildTenCopies()
    registerDispatch(docket, 'BATCH-LS', references, ISSUE_AT)
    const storage = new Map()
    const fake = {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    }
    fake.setItem('contract-review-desk:circulation:v1', JSON.stringify(docket))
    const loaded = loadDocket(fake)
    expect(loaded.dispatches[0].installments).toHaveLength(2)
  })
})
