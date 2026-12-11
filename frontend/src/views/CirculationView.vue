<template>
  <section class="page circulation">
    <div class="page-head"><h2>合同材料流转</h2></div>
    <section class="desk-panel" aria-labelledby="intake-title">
      <h3 id="intake-title">收件登记</h3>
      <div class="desk-actions">
        <button class="btn" type="button" @click="input = JSON.stringify(samplePacket, null, 2)">填入示例材料</button>
        <label>从文件选择 <input type="file" accept="application/json,.json" @change="chooseFile" /></label>
      </div>
      <label class="desk-field">材料 JSON
        <textarea v-model="input" rows="5" spellcheck="false" />
      </label>
      <p class="hint">可在材料里填写“合同标识”“材料角色（主件/附件）”“替代签发编号”，便于归档台按合同核对主件与核准附件。</p>
      <button class="btn primary" type="button" @click="receive">登记材料</button>
    </section>

    <p v-if="message" class="desk-feedback" role="status">{{ message }}</p>
    <section class="desk-panel" aria-labelledby="review-title">
      <h3 id="review-title">审阅记录</h3>
      <label v-if="docket.reviews.length" class="desk-field">合同与版本
        <select v-model="reviewKey" @change="reason = ''">
          <option value="">请选择材料</option>
          <option v-for="review in docket.reviews" :key="packetKey(review.packet)" :value="packetKey(review.packet)">
            {{ packetKey(review.packet) }} · {{ review.state }}
          </option>
        </select>
      </label>
      <p v-else>还没有登记的材料。</p>
      <template v-if="current">
        <p>交付对象 {{ current.packet.counterparty }} · 合同 {{ current.packet.contractId }} · 角色 {{ current.packet.role }}</p>
        <div class="desk-columns">
          <section aria-label="经办原件">
            <h4>经办原件</h4>
            <ContractSections :sections="current.packet.sections" show-scope />
          </section>
          <section aria-label="交付预览">
            <h4>交付预览</h4>
            <ContractSections v-if="visibleSections.length" :sections="visibleSections" />
            <p v-else>没有可交付正文。</p>
          </section>
        </div>
        <template v-if="current.state === '待审阅'">
          <button class="btn primary" type="button" @click="issueCurrent">签发给交付对象</button>
          <label class="desk-field">退回原因 <input v-model="reason" maxlength="1000" /></label>
          <button class="btn" type="button" @click="returnCurrent">退回材料</button>
        </template>
        <p v-else-if="current.reason">退回原因 {{ current.reason }}</p>
      </template>
    </section>

    <section class="desk-panel" aria-labelledby="delivery-title">
      <h3 id="delivery-title">签发和归档</h3>
      <RouterLink to="/delivery-reader">打开交付件查验页</RouterLink>
      <label v-if="docket.deliveries.length" class="desk-field">签发编号
        <select v-model="deliveryKey">
          <option value="">请选择签发件</option>
          <option v-for="item in docket.deliveries" :key="item.copy.reference" :value="item.copy.reference">
            {{ item.copy.reference }} · {{ item.copy.counterparty }} · {{ copyRole(item.copy) }}{{ item.supersededAt ? '（已替代）' : '' }}
          </option>
        </select>
      </label>
      <p v-else>还没有签发件。</p>
      <article v-if="delivery" aria-label="交付件">
        <p>{{ delivery.copy.reference }} · {{ delivery.copy.counterparty }} · 合同 {{ contractKey(delivery.copy) }} · {{ copyRole(delivery.copy) }}</p>
        <ContractSections :sections="delivery.copy.sections" />
        <p v-if="delivery.supersededAt" class="warn-text">已被 {{ delivery.supersededBy }} 替代，仅保留回查，不再参与归档核对。</p>
        <p v-if="delivery.acknowledgedAt">已登记收件回执<span v-if="delivery.receipt">（文件已核对）</span></p>
        <p v-if="delivery.archivedAt">已归档</p>
        <div class="desk-actions">
          <button class="btn" type="button" @click="downloadCopy(delivery.copy)">下载交付件</button>
          <button class="btn" type="button" :disabled="!!delivery.acknowledgedAt || !!delivery.supersededAt" @click="markReceived">手工登记收件回执</button>
          <label>核对收件回执文件 <input type="file" accept="application/json,.json" :disabled="!!delivery.archivedAt" @change="checkReceiptFile" /></label>
          <button class="btn" type="button" :disabled="!delivery.acknowledgedAt || !!delivery.archivedAt" @click="markArchived">归档交付件</button>
        </div>
        <div class="desk-actions">
          <label>试办回执（按回执内的签发编号核对，不落盘） <input type="file" accept="application/json,.json" @change="trialReceiptFile" /></label>
        </div>
        <p v-if="receipttrial" class="trial-result" :class="{ bad: !receipttrial.matched }">{{ receipttrial.message }}</p>
      </article>
    </section>

    <section class="desk-panel" aria-labelledby="dispatch-title">
      <h3 id="dispatch-title">交接批次</h3>
      <form v-if="docket.deliveries.length" @submit.prevent="createDispatch">
        <label class="desk-field">交接批号 <input v-model="dispatchId" required maxlength="48" /></label>
        <p class="hint">已有批号可直接续办：本次只交出尚未交出的签发件，已签收的不会再被重复交出。单次交接包上限 {{ formatBytes(dispatchLimit) }}。</p>
        <fieldset>
          <legend>选入签发件</legend>
          <div v-for="item in docket.deliveries" :key="item.copy.reference">
            <label>
              <input v-model="dispatchReferences" type="checkbox" :value="item.copy.reference" />
              {{ item.copy.reference }} · {{ copyRole(item.copy) }}
              <template v-if="item.supersededAt">（已替代）</template>
              <template v-else-if="item.acknowledgedAt">（已签收）</template>
            </label>
          </div>
        </fieldset>
        <p v-if="planMessage" class="trial-result" :class="{ bad: !planOk }">{{ planMessage }}</p>
        <button class="btn" type="submit">登记交接批次</button>
      </form>
      <p v-else>签发后可将多份材料整理为一个交接包。</p>
      <ul class="reply-list">
        <li v-for="item in docket.dispatches" :key="item.id">
          <strong>{{ item.id }}</strong> · {{ item.recipient }} · 共 {{ item.references.length }} 份
          <p class="hint">整批 {{ formatBytes(capacityFor(item.id).bytes) }} / 上限 {{ formatBytes(dispatchLimit) }}</p>
          <ol class="installment-list">
            <li v-for="installment in installmentsFor(docket, item)" :key="installment.sequence">
              第 {{ installment.sequence }} 次 · {{ installment.references.length }} 份 ·
              实发 {{ formatBytes(installment.bytes) }} / 上限 {{ formatBytes(dispatchLimit) }} ·
              <span :class="['state', installment.status]">{{ installment.status }}</span>
              <ul>
                <li v-for="reference in installment.references" :key="reference">{{ reference }}</li>
              </ul>
              <div class="desk-actions">
                <button class="btn" type="button" @click="exportInstallment(item.id, installment.sequence)">下载本次交接包</button>
                <button class="btn" type="button" :disabled="installment.status === '已确认'" @click="markReview(item.id, installment.sequence)">保留待复核</button>
                <button class="btn" type="button" :disabled="installment.status === '已确认'" @click="confirmPartially(item.id, installment.sequence)">凭实收证明部分确认</button>
                <button class="btn" type="button" :disabled="installment.status === '已确认'" @click="confirmWhole(item.id, installment.sequence)">确认本次交接</button>
                <button class="btn" type="button" :disabled="installment.status === '已确认'" @click="supplement(item.id, installment.sequence)">补交未签收附件</button>
              </div>
            </li>
          </ol>
        </li>
      </ul>
    </section>

    <section class="desk-panel" aria-labelledby="archive-title">
      <h3 id="archive-title">归档台</h3>
      <p v-if="!contracts.length">还没有可归档的合同。</p>
      <table v-else class="data-table">
        <thead>
          <tr><th>合同</th><th>有效签发件</th><th>有效回执</th><th>试办结果</th><th>办理</th></tr>
        </thead>
        <tbody>
          <tr v-for="contract in contracts" :key="contract.contractId">
            <td>{{ contract.contractId }}</td>
            <td>
              <span v-for="copy in contract.copies.filter(c => !c.superseded)" :key="copy.reference">
                {{ copy.reference }}（{{ copy.role }}）<br />
              </span>
            </td>
            <td>
              <span v-for="copy in contract.copies.filter(c => !c.superseded)" :key="copy.reference">
                {{ copy.receipt ? '已签收' : '缺回执' }}<br />
              </span>
            </td>
            <td>{{ contract.ready ? '可以归档' : `待有效回执：${contract.pending.join('、')}` }}</td>
            <td class="row-actions">
              <button class="link" type="button" @click="trialArchive(contract.contractId)">试办</button>
              <button class="link" type="button" :disabled="!contract.ready" @click="doArchive(contract.contractId)">归档结案</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="archiveMessage" class="trial-result">{{ archiveMessage }}</p>
    </section>

    <section v-if="delivery" class="desk-panel" aria-labelledby="reply-title">
      <h3 id="reply-title">办理修订回传</h3>
      <label>选择修订回传文件 <input type="file" accept="application/json,.json" @change="readReplyFile" /></label>
      <p v-if="!replies.length">此签发件没有登记回传。</p>
      <ul v-else class="reply-list">
        <li v-for="reply in replies" :key="JSON.stringify(reply.edit)">
          <p>{{ reply.edit.sectionId }} · {{ reply.edit.replacement }}</p>
          <button v-if="reply.nextReference" class="btn" type="button" @click="reviewKey = reply.nextReference || ''">打开后续材料</button>
          <form v-else @submit.prevent="revise(reply.edit, $event)">
            <label>后续版本 <input name="version" required maxlength="48" /></label>
            <button class="btn" type="submit">创建后续材料</button>
          </form>
        </li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { listRows } from '@/data/local-store'
import ContractSections from '@/components/ContractSections.vue'
import {
  acknowledge, archiveContract, archiveCopy, capacityReport, confirmInstallment, confirmInstallmentPartially,
  contractArchiveStatus, contractIds, contractKey, copyRole, counterpartySections, createRevisedPacket,
  dispatchCapacity, dispatchLimit, dispatchPackageFor, downloadCopy, downloadJson, installmentsFor, issue, loadDocket,
  markInstallmentForReview, openSupplementaryInstallment, packetKey, planDispatch, readPacket, recordReceipt,
  register, registerDispatch, returnForChange, samplePacket, saveReturnedEdit, trialArchiveContract, trialReceipt,
  updateDocket, verifyReceipt, verifyReturnedEdit,
} from '@/domain/material-circulation'
import type { Docket, ReceiptTrial, ReturnedEdit } from '@/domain/material-circulation'

const EMPTY_DOCKET: Docket = { reviews: [], deliveries: [], replies: [], dispatches: [] }
const docket = ref<Docket>(EMPTY_DOCKET)
const route = useRoute()
const input = ref('')
const message = ref('')
const reason = ref('')
const reviewKey = ref('')
const deliveryKey = ref('')
const dispatchId = ref('')
const dispatchReferences = ref<string[]>([])
const receipttrial = ref<ReceiptTrial | null>(null)
const archiveMessage = ref('')
const planMessage = ref('')
const planOk = ref(true)
const current = computed(() => docket.value.reviews.find(review => packetKey(review.packet) === reviewKey.value))
const visibleSections = computed(() => current.value ? counterpartySections(current.value.packet) : [])
const delivery = computed(() => docket.value.deliveries.find(item => item.copy.reference === deliveryKey.value))
const contracts = computed(() => contractIds(docket.value).map(contractId => contractArchiveStatus(docket.value, contractId)))

const replies = computed(() => docket.value.replies.filter(item => item.edit.reference === deliveryKey.value))

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function capacityFor(id: string) {
  return capacityReport(docket.value, id, null)
}

function refresh() {
  try {
    docket.value = loadDocket(localStorage)
  } catch {
    message.value = '本地材料记录无法读取，请保留原记录以备核查。'
  }
}

function prepareSource() {
  const contract = route.query.contract
  if (typeof contract !== 'string' || !contract) return
  const rows = listRows('clause').filter(row => row['文档编号'] === contract && row.status === '已核准')
  if (!rows.length) {
    message.value = '这份合同没有已核准条款。'
    return
  }
  input.value = JSON.stringify({
    documentId: contract,
    revision: '',
    counterparty: '',
    contractId: contract,
    role: '主件',
    sections: rows.map(row => ({
      id: `clause-${row.id}`,
      text: String(row['条款正文'] ?? ''),
      format: '正文',
      scope: '仅供经办',
    })),
  }, null, 2)
  message.value = '已载入核准条款。请确认版本、交付对象及每段的阅览范围。'
}

onMounted(() => {
  refresh()
  prepareSource()
  window.addEventListener('storage', refresh)
})
onUnmounted(() => window.removeEventListener('storage', refresh))

async function chooseFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 256 * 1024) throw new Error('材料超过 256 KiB')
    input.value = await file.text()
    message.value = '文件已载入，确认内容后登记。'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '文件无法读取'
  } finally {
    target.value = ''
  }
}

function change(action: (current: Docket) => void, feedback: string): boolean {
  try {
    docket.value = updateDocket(localStorage, action)
    message.value = feedback
    return true
  } catch (error) {
    message.value = error instanceof Error ? error.message : '材料无法办理'
    return false
  }
}

function receive() {
  let key = ''
  if (change(data => {
    const packet = readPacket(input.value)
    register(data, packet)
    key = packetKey(packet)
  }, '材料已登记。')) {
    reviewKey.value = key
    reason.value = ''
    input.value = ''
  }
}

function issueCurrent() {
  if (change(data => issue(data, reviewKey.value, new Date().toISOString()), '交付件已签发。')) {
    deliveryKey.value = reviewKey.value
  }
}

function returnCurrent() {
  if (change(data => returnForChange(data, reviewKey.value, reason.value), '材料已退回。')) reason.value = ''
}

async function checkReceiptFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receipt = await verifyReceipt(await file.text(), copy)
    if (deliveryKey.value !== copy.reference) throw new Error('选中的签发件已改变，请重新选择回执文件')
    change(data => recordReceipt(data, receipt), '收件回执文件已核对。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '收件回执无法核对'
  } finally {
    target.value = ''
  }
}

async function trialReceiptFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const body = await file.text()
    receipttrial.value = await trialReceipt(docket.value, body)
  } catch (error) {
    receipttrial.value = null
    message.value = error instanceof Error ? error.message : '收件回执无法试办'
  } finally {
    target.value = ''
  }
}

async function readReplyFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const copy = delivery.value?.copy
  if (!copy || !file) return
  try {
    if (file.size > 16 * 1024) throw new Error('修订回传文件超过 16 KiB')
    const edit = await verifyReturnedEdit(await file.text(), copy)
    if (deliveryKey.value !== copy.reference) throw new Error('签发件已切换，请重新选择回传文件')
    change(data => saveReturnedEdit(data, edit), '修订回传已登记。')
  } catch (error) {
    message.value = error instanceof Error ? error.message : '修订回传无法办理'
  } finally {
    target.value = ''
  }
}

function revise(edit: ReturnedEdit, event: Event) {
  const form = event.target as HTMLFormElement
  const version = String(new FormData(form).get('version') ?? '')
  let next = ''
  if (change(data => { next = createRevisedPacket(data, edit, version) }, '后续材料已登记，等待审阅。')) {
    reviewKey.value = next
    reason.value = ''
  }
}

function previewPlan() {
  planMessage.value = ''
  planOk.value = true
  if (!dispatchId.value || !dispatchReferences.value.length) return
  try {
    const plan = planDispatch(docket.value, dispatchId.value, dispatchReferences.value)
    planOk.value = plan.groups.every(group => group.bytes <= dispatchCapacity)
    planMessage.value = plan.groups.length > 1
      ? `本次将拆成 ${plan.groups.length} 次交接：${plan.groups.map((group, index) => `第 ${index + 1} 次 ${group.references.length} 份 ${formatBytes(group.bytes)}`).join('；')}`
      : `本次 1 次交接：${plan.groups[0].references.length} 份，实发 ${formatBytes(plan.groups[0].bytes)} / 上限 ${formatBytes(dispatchLimit)}`
  } catch (error) {
    planOk.value = false
    planMessage.value = error instanceof Error ? error.message : '交接范围无法核对'
  }
}

function createDispatch() {
  if (change(data => { registerDispatch(data, dispatchId.value, dispatchReferences.value, new Date().toISOString()) }, '交接批次已登记。')) {
    dispatchId.value = ''
    dispatchReferences.value = []
    planMessage.value = ''
  }
}

function exportInstallment(id: string, sequence: number) {
  try {
    downloadJson(dispatchPackageFor(loadDocket(localStorage), id, sequence), `${id}-${sequence}-dispatch.json`)
  } catch (error) {
    message.value = error instanceof Error ? error.message : '交接包无法下载'
  }
}

function markReview(id: string, sequence: number) {
  change(data => { markInstallmentForReview(data, id, sequence) }, '本次交接已保留待复核。')
}

function confirmPartially(id: string, sequence: number) {
  change(data => { confirmInstallmentPartially(data, id, sequence, new Date().toISOString()) }, '已按实收证明部分确认本次交接。')
}

function confirmWhole(id: string, sequence: number) {
  change(data => { confirmInstallment(data, id, sequence, new Date().toISOString()) }, '本次交接已确认。')
}

function supplement(id: string, sequence: number) {
  const dispatch = docket.value.dispatches.find(item => item.id === id)
  if (!dispatch) return
  const installment = installmentsFor(docket.value, dispatch).find(item => item.sequence === sequence)
  if (!installment) return
  const pending = installment.references.filter(reference => {
    const item = docket.value.deliveries.find(candidate => candidate.copy.reference === reference)
    return item && !item.receipt && !item.supersededAt
  })
  change(data => { openSupplementaryInstallment(data, id, pending, new Date().toISOString()) }, '已在同一批号下开出附件补交。')
}

function trialArchive(contractId: string) {
  try {
    archiveMessage.value = trialArchiveContract(docket.value, contractId).message
  } catch (error) {
    archiveMessage.value = error instanceof Error ? error.message : '归档试办失败'
  }
}

function doArchive(contractId: string) {
  change(data => { archiveContract(data, contractId, new Date().toISOString()) }, `合同 ${contractId} 已归档结案。`)
}

function markReceived() {
  change(data => acknowledge(data, deliveryKey.value, new Date().toISOString()), '收件回执已登记。')
}

function markArchived() {
  change(data => archiveCopy(data, deliveryKey.value, new Date().toISOString()), '交付件已归档。')
}

// 勾选变化时自动更新拆次与容量预览。
watch([dispatchId, dispatchReferences], previewPlan, { deep: true })
</script>

<style scoped>
.circulation { max-width: 72rem; }
.desk-panel { margin-block: 1rem; padding: 1rem; border: 1px solid #d7dee8; border-radius: .5rem; background: white; }
.desk-panel h3 { margin: 0 0 .8rem; }
.desk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; margin-block: .4rem; }
.desk-field { display: grid; gap: .35rem; margin-block: .75rem; max-width: 44rem; }
.desk-field textarea, .desk-field input, .desk-field select { font: inherit; padding: .5rem; border: 1px solid #aab5c3; border-radius: .3rem; width: 100%; }
.desk-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-block: .75rem; }
.desk-columns section { padding: .7rem; background: #f6f8fa; border-radius: .3rem; }
.desk-columns h4 { margin: 0; }
.desk-feedback { padding: .7rem; background: #eef4fc; }
.reply-list { padding-inline-start: 1.5rem; }
.installment-list > li { margin-block: .7rem; padding: .6rem .7rem; background: #f6f8fa; border-radius: .4rem; }
.hint { color: #4b5563; font-size: .85rem; }
.trial-result { color: #1e6b3a; }
.trial-result.bad { color: #b42318; }
.warn-text { color: #b42318; }
.state { font-weight: 600; }
.state.已确认 { color: #1e6b3a; }
.state.待复核, .state.部分确认 { color: #b05a00; }
.state.待确认 { color: #4b5563; }
</style>
