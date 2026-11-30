import {normalize} from './data.js';

export const COLLECTIONS = {projects:'项目', tasks:'任务', items:'收藏', inbox:'收件', journals:'每日记录', ledger:'收支', opportunities:'商业机会'};
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

export function readBackup(text) {
  if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw Error('备份文件超过 10MB');
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('备份格式不正确');
  if (parsed.app !== undefined && parsed.app !== 'personal-os') throw Error('这不是 Personal OS 的备份文件');
  const source = parsed.data ?? parsed;
  return {
    data: normalize(source),
    sourceVersion: source.schemaVersion ?? 1,
    exportedAt: typeof parsed.exportedAt === 'string' && !isNaN(Date.parse(parsed.exportedAt)) ? parsed.exportedAt : '',
  };
}

export function backupComparison(current, incoming) {
  return Object.entries(COLLECTIONS).map(([key,label]) => ({
    key, label, current: current ? (current[key]??[]).length : null, incoming: incoming[key].length,
  }));
}
