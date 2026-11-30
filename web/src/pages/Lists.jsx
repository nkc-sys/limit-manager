import { useState } from 'react';
import AppList from '../components/AppList';
import { Segmented } from '../components/ui';
import { short } from '../lib/money';

const GROUPS = {
  진행중: ['신청', '승인', '자서완료'],
  완료: ['실행'],
  종료: ['반려', '취소', '기한만료'],
};

export function MyApps({ ctx }) {
  const [tab, setTab] = useState('진행중');
  const list = ctx.apps.filter((a) => a.member_id === ctx.me.id && GROUPS[tab].includes(a.status));
  return (
    <div className="page">
      <Segmented options={Object.keys(GROUPS)} value={tab} onChange={setTab} />
      <AppList ctx={ctx} list={list} mode="mine" />
    </div>
  );
}

export function Approvals({ ctx }) {
  const [tab, setTab] = useState('승인대기');
  const [team, setTeam] = useState('');
  const filters = {
    승인대기: (a) => a.status === '신청',
    진행중: (a) => ['승인', '자서완료'].includes(a.status),
    전체: () => true,
  };
  const list = ctx.apps
    .filter(filters[tab])
    .filter((a) => !team || String(a.team_id) === team);
  const waiting = ctx.apps.filter((a) => a.status === '신청');
  return (
    <div className="page">
      <div className="summary-row">
        <div><span className="muted small">승인 대기</span><strong>{waiting.length}건</strong></div>
        <div><span className="muted small">대기 금액</span><strong>{short(waiting.reduce((s, a) => s + Number(a.amount), 0))}</strong></div>
      </div>
      <Segmented options={Object.keys(filters)} value={tab} onChange={setTab} />
      <select className="filter" value={team} onChange={(e) => setTeam(e.target.value)}>
        <option value="">전체 팀</option>
        {ctx.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <AppList ctx={ctx} list={list} mode="admin" />
    </div>
  );
}
