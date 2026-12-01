import React from 'react';
import { qualityPeriods } from './quality-periods.mjs';
import { displayDateTime } from './display-time.mjs';
import './fingerprint-quality-timeline.css';

const labels = { unknown: '尚未确认', match: '未降智', mismatch: '降智' };
export function FingerprintQualityTimeline({ quality, joinedAt }) {
  const periods = qualityPeriods(quality?.timeline, joinedAt);
  return <section className="fingerprint-quality-history" aria-label="加入以来的降智状态">
    <h3>加入以来的降智状态</h3>
    {joinedAt && <p>账号加入：{displayDateTime(joinedAt)}</p>}
    <p>按已保存的检测结果划分时段。首次确认前标为“尚未确认”，检测异常不视为恢复。</p>
    {periods.length ? <ol aria-label="完整降智状态时段">
      {periods.map(period => <li key={period.from} className={`is-${period.status}`}>
        <strong>{labels[period.status]}</strong>
        <span><time dateTime={period.from}>{displayDateTime(period.from)}</time>
          <span aria-hidden="true"> → </span>
          {period.to ? <time dateTime={period.to}>{displayDateTime(period.to)}</time> : '至今'}</span>
      </li>)}
    </ol> : <p>暂无已保存的状态记录。</p>}
  </section>;
}
