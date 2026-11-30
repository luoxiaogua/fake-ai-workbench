import {validDate} from './review.js';

export const DRAFT_PREFIX = 'personal-os.journal-draft.';

function validate(date, record) {
  if (!validDate(date) || !record || typeof record !== 'object') throw Error('草稿格式不正确');
  if (!['low','normal','high'].includes(record.energy)) throw Error('草稿精力状态不正确');
  for (const key of ['wins','blockers','next']) {
    if (typeof record[key] !== 'string' || record[key].length > (key === 'next' ? 200 : 20000)) throw Error('草稿内容格式或长度不正确');
  }
  return {energy:record.energy, wins:record.wins, blockers:record.blockers, next:record.next};
}

// Independent keys prevent two windows editing different dates from overwriting each other.
export class JournalDraftStore {
  constructor(storage = globalThis.localStorage) { this.storage = storage; this.snapshots = new Map(); }

  load() {
    const drafts = {}, errors = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(DRAFT_PREFIX)) continue;
      const date = key.slice(DRAFT_PREFIX.length);
      const raw = this.storage.getItem(key);
      this.snapshots.set(date, raw);
      try { drafts[date] = validate(date, JSON.parse(raw)); }
      catch { errors.push(date); }
    }
    return {drafts, errors};
  }

  save(date, values) {
    const record = validate(date, values);
    this.check(date);
    const serialized = JSON.stringify(record);
    this.storage.setItem(DRAFT_PREFIX + date, serialized);
    this.snapshots.set(date, serialized);
  }

  remove(date) {
    this.check(date);
    this.storage.removeItem(DRAFT_PREFIX + date);
    this.snapshots.set(date, null);
  }

  check(date) {
    if (this.storage.getItem(DRAFT_PREFIX + date) !== (this.snapshots.get(date) ?? null)) {
      throw Error('其他窗口已修改这一天的草稿，请先复制当前内容，再刷新核对');
    }
  }
}
