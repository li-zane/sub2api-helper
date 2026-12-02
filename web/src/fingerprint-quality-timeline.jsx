import React, { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { qualityPeriods, formatQualityDuration } from './quality-periods.mjs';
import { displayDateTime } from './display-time.mjs';
import { useDisplayTimeZone } from './use-display-time.jsx';
import './fingerprint-quality-timeline.css';

const labels = { unknown: '尚未确认', match: '不降智', mismatch: '降智' };
const checkLabels = { match: '不降智', mismatch: '降智', unknown: '结果未确认', error: '检测失败' };
const methods = { fingerprint: '指纹', candy: '糖果题', regex: '前置正则' };
const sources = { manual: '手动', scheduled: '定时', import: '导入后', overload_resume: '过载恢复后' };

function PeriodChecks({ period }) {
  const records = period.records || [];
  if (!records.length) return <p className="quality-period-empty">本区间暂无已保存的检测记录</p>;
  return <ul className="quality-period-checks" aria-label="区间首尾检测记录">
    {records.map((record, index) => <React.Fragment key={record.id}>
      {index === 2 && period.omittedCount > 0 && <li className="quality-check-omission">
        <span aria-hidden="true">···</span> 中间省略 {period.omittedCount} 次检测 <span aria-hidden="true">···</span>
      </li>}
      <li className={`quality-check-card is-${record.status}`}>
        <div className="quality-check-title"><span className="quality-check-verdict">{checkLabels[record.status] || '结果未确认'}</span>
          <span className="quality-check-order">第 {index < 2 ? index + 1 : period.totalChecks - records.length + index + 1} 次</span></div>
        <time dateTime={record.at}>{displayDateTime(record.at)}</time>
        <span className="quality-check-source">{[methods[record.method], sources[record.source]].filter(Boolean).join(' · ') || '来源未记录'}</span>
      </li>
    </React.Fragment>)}
  </ul>;
}

export function QualityPeriodList({ periods, label = '完整降智状态时段', showChecks = false }) {
  useDisplayTimeZone();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <ol className="quality-period-list" aria-label={label}>
    {periods.map((period, index) => {
      const previous = periods[index - 1];
      const transition = period.status === 'mismatch' ? '后发生降智'
        : period.status === 'match' ? previous?.status === 'mismatch' ? '后恢复不降智' : '起确认不降智' : '起等待首次确认';
      return <li key={`${period.from}:${period.status}`} className={`quality-period is-${period.status}`}>
        <div className="quality-period-heading">
          <strong className="quality-period-duration"><span className="quality-period-dot" aria-hidden="true" />{labels[period.status]} {formatQualityDuration(period.from, period.to, now)}</strong>
          <span className="quality-period-state">{period.to ? '已结束' : '持续中'}</span>
        </div>
        <p className="quality-period-transition"><time dateTime={period.from}>{displayDateTime(period.from)}</time> {transition}</p>
        <div className="quality-period-meta">
          <span><Clock3 size={12} aria-hidden="true" />{period.to ? <>截至 <time dateTime={period.to}>{displayDateTime(period.to)}</time></> : '截至现在'}</span>
          {previous && <span>{labels[previous.status]} {formatQualityDuration(previous.from, previous.to, now)} 后{period.status === 'mismatch' ? '发生降智' : previous.status === 'mismatch' ? '恢复' : '确认不降智'}</span>}
          {showChecks && <span>本区间 {period.totalChecks || 0} 次检测</span>}
        </div>
        {showChecks && <PeriodChecks period={period} />}
      </li>;
    })}
  </ol>;
}

export function FingerprintQualityTimeline({ quality, joinedAt }) {
  const periods = qualityPeriods(quality?.timeline, joinedAt);
  return <section className="fingerprint-quality-history" aria-label="加入以来的降智状态">
    <h3>加入以来的降智状态</h3>
    {joinedAt && <p>账号加入：{displayDateTime(joinedAt)}</p>}
    <p>时间按首次观测到状态变化的检测划分；异常和未确认结果不代表恢复。</p>
    {periods.length ? <QualityPeriodList periods={periods} /> : <p>暂无已保存的状态记录。</p>}
  </section>;
}
