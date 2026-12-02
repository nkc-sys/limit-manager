# 가상 테스트 데이터 생성기 — 법정동 자료: npm 패키지 cronozen-region-codes 의 legal-dong.json
import json, random, datetime as dt
random.seed(20270101)
D=lambda s: dt.date.fromisoformat(s)
HOL={'2026-12-25','2027-01-01','2027-02-06','2027-02-07','2027-02-08','2027-02-09','2027-03-01'}
def biz(d): return d.weekday()<5 and d.isoformat() not in HOL
def bd_after(s,e):
    n=0; d=s+dt.timedelta(1)
    while d<=e:
        if biz(d): n+=1
        d+=dt.timedelta(1)
    return n

# ---- 법정동 (실제 코드)
dongs=[x for x in json.load(open('legal-dong.json')) if x['isActive'] and x['code'].endswith('00')]
REG=[('서울특별시','강서구'),('서울특별시','마포구'),('서울특별시','양천구'),('인천광역시','서구'),('인천광역시','연수구'),
     ('인천광역시','부평구'),('경기도','김포시'),('경기도','고양시 일산서구'),('경기도','부천시 원미구')]
byreg={r:[x for x in dongs if (x['sido'],x['sigungu'])==r] for r in REG}
SIDO_SHORT={'서울특별시':'서울','인천광역시':'인천','경기도':'경기'}

# ---- 팀·상담사 (가상 이름)
TEAMS=['한빛팀','누리팀','다온팀','라온팀','마루팀','바른팀','새봄팀','아라팀','온새미팀','이음팀','지음팀',
       '채움팀','청솔팀','푸른팀','하람팀','해솔팀','가람팀','나래팀','단비팀','미르팀','보람팀']
SIZES=[20,14,11,9,8,8,7,6,6,5,5,4,4,4,3,3,3,2,2,1,1]   # 합계 126 (+빅뱅팀 기존 인원 포함 약 130명)
SUR=list('김이박최정강조윤장임한오서신권황안송전홍유고문양손배백허남심노하곽성차주우구민류나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용')
GIV=['민준','서준','도윤','예준','시우','하준','주원','지호','지후','준우','현우','건우','우진','선우','서진','민재','현준','연우','유준','정우',
     '서연','서윤','지우','서현','민서','하은','하윤','윤서','지유','지민','채원','수아','지아','다은','은서','예은','수빈','소율','예린','지원',
     '태윤','승현','재민','동현','성민','영호','상훈','미경','정희','은영','혜진','경수','용준','상철','순자','영숙','명수','철민','광수','진영']
names=set(); members=[]
mcode=1
for ti,(t,sz) in enumerate(zip(TEAMS,SIZES)):
    region=REG[ti%len(REG)]
    for k in range(sz):
        while True:
            n=random.choice(SUR)+random.choice(GIV)
            if n not in names: names.add(n); break
        join = D('2026-12-01')-dt.timedelta(days=random.choice([random.randint(30,360)]*1 if random.random()<0.25 else [random.randint(400,3600)]))
        members.append(dict(code=f'T{mcode:03d}',name=n,team=t,role='leader' if k==0 else 'counselor',join=join.isoformat(),region=region))
        mcode+=1

# ---- 신청
PRODUCTS={'담보':'[테스트] 국민은행 주담대','전세':'[테스트] 국민은행 전세'}
target={'담보':59_500_000_000,'전세':25_500_000_000}   # 한도의 약 85%
apps=[]
weights=[ (m, 3 if m['role']=='leader' else random.choice([1,1,2,2,3,4])) for m in members]
pool=[m for m,w in weights for _ in range(w)]
for lt in ('담보','전세'):
    used=0
    amounts=[1,1.2,1.5,1.8,2,2.2,2.5,2.8,3] if lt=='담보' else [0.8,1,1.2,1.5,1.7,2,2.4,3]
    while True:
        a=int(random.choice(amounts)*1e8)
        if used+a>target[lt]: break
        m=random.choice(pool)
        # 자서일 1/1~1/31, 실행일: 자서 기준(최장 50일·최소 6영업일)을 지키는 1~2월 영업일
        for _ in range(100):
            s=D('2027-01-01')+dt.timedelta(random.randint(0,30))
            e=s+dt.timedelta(random.randint(7,45))
            if e<=D('2027-02-26') and biz(e) and (e-s).days+1<=50 and bd_after(s,e)>=6: break
        else: continue
        dong=random.choice(byreg[m['region']])
        st=random.choices(['확정','자서완료','실행','반납','자동반납'],[70,12,8,7,3])[0]
        cust=random.choice(SUR)+random.choice(GIV)
        apps.append(dict(m=m['code'],lt=lt,amt=a,sign=s.isoformat(),exec=e.isoformat(),st=st,cust=cust,
                         sido=SIDO_SHORT[dong['sido']],sigungu=dong['sigungu'],bname=dong['umd'],bcode=dong['code'],
                         jibun=f"{dong['sido']} {dong['sigungu']} {dong['umd']}",
                         detail=f"{random.randint(101,120)}동 {random.randint(1,25)}{random.randint(1,4):02d}호",
                         reg=random.randint(0,59)))
        if st not in ('반납','자동반납'): used+=a
apps.sort(key=lambda x:(x['sign'],x['reg']))

def q(s): return "'" + str(s).replace("'","''") + "'"
out=[]
out.append("""-- =====================================================================
-- 016 · 가상 테스트 데이터 (오픈 전 초기화로 삭제)
--  · 가상 팀 21개 + 기존 빅뱅팀 = 22개 팀, 가상 상담사 126명 (아이디 T001~)
--  · 2027년 1월 법인 한도: 담보 700억원 · 전세 300억원 / 2월도 같은 금액
--  · 1월 1일~31일 자서, 실행일은 1~2월 영업일 (최장 50일 · 최소 6영업일 준수)
--  · 물건지는 실제 법정동(서울 강서·마포·양천, 인천 서구·연수·부평, 경기 김포·일산서구·부천 원미)
--  · 테스트 표시: 팀·상담사(T로 시작), 상품·한도풀 이름의 [테스트]
-- =====================================================================
select set_config('app.actor', '테스트 데이터 입력', true);
""")
out.append("insert into public.teams (name) values " + ",".join(f"({q(t)})" for t in TEAMS) + " on conflict (name) do nothing;")
out.append("insert into public.members (member_code, name, team_id, role, join_date, status) values\n" + ",\n".join(
    f"({q(m['code'])},{q(m['name'])},(select id from public.teams where name={q(m['team'])}),{q(m['role'])},{q(m['join'])},'재직')" for m in members)
    + "\non conflict (member_code) do nothing;")
out.append("update public.teams t set leader_id = m.id from public.members m where m.team_id = t.id and m.role = 'leader' and m.member_code like 'T%' and t.leader_id is null;")
out.append(f"""insert into public.products (loan_type, name, max_days, min_business_days, active) values
 ('담보',{q(PRODUCTS['담보'])},50,6,true), ('전세',{q(PRODUCTS['전세'])},50,6,true)
on conflict (loan_type, name) do nothing;""")
pools=[('LM_2027_T001','[테스트] 2027년 1월 법인 담보','담보',70_000_000_000,'2027-01-01','2027-01-31'),
       ('LM_2027_T002','[테스트] 2027년 1월 법인 전세','전세',30_000_000_000,'2027-01-01','2027-01-31'),
       ('LM_2027_T003','[테스트] 2027년 2월 법인 담보','담보',70_000_000_000,'2027-02-01','2027-02-28'),
       ('LM_2027_T004','[테스트] 2027년 2월 법인 전세','전세',30_000_000_000,'2027-02-01','2027-02-28')]
out.append("insert into public.limit_pools (id, level, loan_type, name, amount, start_date, end_date, allocation, memo) values\n"+",\n".join(
    f"({q(i)},'법인',{q(lt)},{q(n)},{a},{q(s)},{q(e)},'선착순','테스트 데이터')" for i,n,lt,a,s,e in pools)+"\non conflict (id) do nothing;")
rows=",\n".join(f"({q(a['m'])},{q(a['lt'])},{a['amt']},{q(a['sign'])},{q(a['exec'])},{q(a['st'])},{q(a['cust'])},{q(a['sido'])},{q(a['sigungu'])},{q(a['bname'])},{q(a['bcode'])},{q(a['jibun'])},{q(a['detail'])},{a['reg']})" for a in apps)
out.append(f"""
do $$
declare r record; v_id bigint; v_m public.members; v_t text; v_prod bigint; v_pool text; v_at timestamptz;
begin
  if exists (select 1 from public.applications a join public.members m on m.id = a.member_id where m.member_code like 'T%') then
    raise notice '테스트 신청이 이미 있어 건너뜁니다.'; return;
  end if;
  for r in select * from (values
{rows}
  ) as x(code, lt, amt, sign, exec, st, cust, sido, sigungu, bname, bcode, jibun, detail, reg)
  order by sign, reg loop
    select * into v_m from public.members where member_code = r.code;
    select name into v_t from public.teams where id = v_m.team_id;
    select id into v_prod from public.products where loan_type = r.lt and name like '[테스트]%' limit 1;
    v_pool := case r.lt when '담보' then 'LM_2027_T001' else 'LM_2027_T002' end;
    -- 신청 시각: 자서일 며칠 전
    v_at := (r.sign::date - (r.reg % 10))::timestamp at time zone 'Asia/Seoul' + make_interval(hours => 9 + r.reg % 9, mins => r.reg);
    insert into public.applications (app_no, member_id, member_code, member_name, team_id, team_name, pool_id, product_id,
        loan_type, customer_name, amount, sign_date, exec_date, status, created_at, updated_at,
        addr_jibun, addr_sido, addr_sigungu, addr_sigungu_code, addr_bname, addr_bcode, addr_apartment, addr_detail,
        signed_at, executed_at, returned_at, reserved_amount)
    values (public.next_app_no(2027), v_m.id, v_m.member_code, v_m.name, v_m.team_id, v_t, v_pool, v_prod,
        r.lt, r.cust, r.amt, r.sign::date, r.exec::date, r.st, v_at, v_at,
        r.jibun, r.sido, r.sigungu, left(r.bcode, 5), r.bname, r.bcode, true, r.detail,
        case when r.st in ('자서완료','실행') then v_at + interval '3 days' end,
        case when r.st = '실행' then v_at + interval '10 days' end,
        case when r.st in ('반납','자동반납') then v_at + interval '2 days' end,
        r.amt)
    returning id into v_id;
    insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, created_at)
    values (v_id, '신청(확정)', null, '확정', v_m.id, v_m.name, v_at);
    if r.st in ('자서완료','실행') then
      insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, created_at)
      values (v_id, '자서완료', '확정', '자서완료', v_m.id, v_m.name, v_at + interval '3 days');
    end if;
    if r.st = '실행' then
      insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, created_at)
      values (v_id, '실행', '자서완료', '실행', v_m.id, v_m.name, v_at + interval '10 days');
    end if;
    if r.st = '반납' then
      insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, reason, created_at)
      values (v_id, '반납', '확정', '반납', v_m.id, v_m.name, '고객 취소', v_at + interval '2 days');
    end if;
    if r.st = '자동반납' then
      insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, created_at)
      values (v_id, '자동반납', '확인필요', '자동반납', null, '시스템(마감 처리)', v_at + interval '2 days');
      insert into public.violations (member_id, application_id, kind, memo, created_at)
      values (v_m.id, v_id, '자동반납', '자서 미보고로 다음 날 12시 자동 반납 (테스트)', v_at + interval '2 days');
    end if;
  end loop;
end $$;

select loan_type, count(*) 건수, sum(amount) filter (where public.is_holding(status)) 점유금액
  from public.applications where member_code like 'T%' group by loan_type;
""")
open('migrations/20261203000016_seed_test_data.sql','w').write("\n".join(out))
from collections import Counter
print(len(members), len(apps), Counter(a['st'] for a in apps), Counter(a['lt'] for a in apps))
print(sum(a['amt'] for a in apps if a['lt']=='담보' and a['st'] not in ('반납','자동반납'))/1e8, sum(a['amt'] for a in apps if a['lt']=='전세' and a['st'] not in ('반납','자동반납'))/1e8)
print(min(a['exec'] for a in apps), max(a['exec'] for a in apps), Counter(a['sigungu'] for a in apps).most_common(4))
