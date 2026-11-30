import {weeklySummary} from './review.js';
// Views receive escaped rendering helpers and never modify persisted data.
export function journalView(state,{e,head,field,select,btn,empty,today}) {
  const date=state.journalDate;
  const saved=state.data.journals.find(j=>j.date===date);
  const draft=state.journalDrafts[date];
  const record=draft||saved||{wins:'',blockers:'',next:'',energy:'normal'};
  const linked=saved&&state.data.tasks.find(t=>t.sourceId===saved.id);
  return head('每日记录','写下今天的收获、卡点和下一步。可以补记过去的日期。')+`
    <div class="filterbar"><label for="journalDate">记录日期</label><input id="journalDate" type="date" value="${e(date)}"><a href="#review">查看本周回顾 →</a></div>
    <form id="journalForm" class="panel journal-form" data-date="${e(date)}">
      ${select('今天的精力','energy',{low:'需要休息',normal:'平稳',high:'状态不错'},record.energy)}
      ${field('今天有哪些收获？','wins',record.wins,'textarea')}
      ${field('遇到了什么困难？','blockers',record.blockers,'textarea')}
      <div class="field"><label for="f-next">下一步想做什么？（最多 200 字）</label><textarea id="f-next" name="next" maxlength="200">${e(record.next)}</textarea></div>
      <div class="actions"><button class="button button-primary" type="submit">保存记录</button><button class="button button-quiet" type="button" id="discardDraft" data-action="discard-draft" ${draft?'':'hidden'}>放弃草稿</button><span class="muted" id="journalSaveState" role="status">${state.draftErrors[date]?e('草稿未能保留：'+state.draftErrors[date]+'。请勿关闭页面。'):draft?'已找回本机草稿 · 尚未正式保存':saved?'已保存':'尚未记录'}</span></div>
      <p class="muted">编辑时自动保留本机草稿，刷新或重新打开同一浏览器仍可继续。点击「保存记录」后才会纳入周回顾与备份。精力状态只供自己回顾，不计分。</p>
    </form>
    <section class="panel detail-library"><h2>把回顾接到行动</h2>${linked?`<p>已生成任务：${e(linked.title)}</p><a href="#tasks">去任务页调整日期和项目 →</a>`:saved?.next?`<p class="note">${e(saved.next)}</p>${btn('将已保存的下一步转为任务','journal-task',saved.id)}`:empty('保存下一步之后，可以在这里生成任务。')}</section>
    <div class="section-title">最近的记录与草稿</div><div class="journal-history">${[...new Set([...Object.keys(state.journalDrafts),...state.data.journals.map(j=>j.date)])].sort().reverse().slice(0,14).map(day=>`<a href="#journal/${day}">${e(day)}${day===today()?' · 今天':''}${state.journalDrafts[day]?' · 草稿':''}</a>`).join('')||empty('写下第一条记录，就从今天开始。')}</div>`;
}
export function reviewView(state,{e,head,empty,taskRow}) {
  const report=weeklySummary(state.data,state.reviewDate);
  const stats=[['完成的任务',report.completed.length],['留下记录的天数',report.journals.length],['所选周尚未完成的到期任务',report.due.length]];
  return head('每周回顾','基于任务和每日记录整理；没有使用 AI，也不会为缺失数据补造结论。')+`
    <div class="filterbar"><label for="reviewDate">选择周内任一天</label><input id="reviewDate" type="date" value="${e(state.reviewDate)}"><span>${report.start} — ${report.end}</span></div>
    <div class="review-stats">${stats.map(([label,n])=>`<div class="stat-card"><div class="stat-top">${label}</div><div class="stat-value">${n}</div></div>`).join('')}</div>
    <section class="panel"><h2>本周完成</h2>${report.completed.map(taskRow).join('')||empty('这一周暂无有明确完成日期的任务。')}<p class="muted">按当前仍为完成状态的任务统计。${report.unknownCompleted} 个历史已完成任务缺少完成日期，未计入周统计。重新打开的任务也不计入。</p></section>
    <section class="panel detail-library"><h2>回看记录</h2>${report.journals.map(j=>`<article class="review-entry"><a href="#journal/${j.date}">${j.date}</a><span class="tag">${{low:'需要休息',normal:'平稳',high:'状态不错'}[j.energy]}</span>${[['收获',j.wins],['困难',j.blockers],['下一步',j.next]].filter(([,text])=>text).map(([label,text])=>`<p class="note"><strong>${label}：</strong>${e(text)}</p>`).join('')}</article>`).join('')||empty('所选周还没有每日记录。')}</section>
    <section class="panel detail-library"><h2>重新安排</h2><p class="muted">当前共有 ${report.overdue} 项逾期。下面是所选周到期、至今未完成的活跃项目任务；点击名称调整日期。</p>${report.due.map(taskRow).join('')||empty('所选周没有需要重新安排的到期任务。')}</section>`;
}
