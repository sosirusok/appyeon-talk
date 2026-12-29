import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { TABLES, two } from '../../shared/rules';
import type { QrRow } from '../../shared/types';
import { Icon } from '../ui/icons';
import { Btn, confirm, Pick, Row, Sheet, toast, Toggle } from '../ui/kit';
import { Head } from './bits';
import { card, download, png } from './card';
import { call, run } from './state';

type Per = '4' | '8';

export function QrPage() {
  const [data, setData] = useState<{ list: QrRow[]; site: string } | null>(null);
  const [per, setPer] = useState<Per>('4');
  const [light, setLight] = useState(false);
  const [one, setOne] = useState<number | null>(null);
  const [zip, setZip] = useState(0);
  const [paper, setPaper] = useState(false);
  useEffect(() => void run(call('qr', {}).then(setData)), []);
  const site = data?.site || location.origin;
  const cards = useMemo(
    () => (data?.list ?? []).map((r) => ({ ...r, url: `${site}/q/${r.code}`, svg: card(r.no, `${site}/q/${r.code}`, light) })),
    [data, site, light],
  );

  useEffect(() => {
    if (!paper) return;
    const end = () => setPaper(false);
    addEventListener('afterprint', end);
    // 렌더링 완료 후 인쇄
    const t = setTimeout(() => window.print(), 350);
    return () => {
      clearTimeout(t);
      removeEventListener('afterprint', end);
    };
  }, [paper]);

  const save = async () => {
    try {
      const { zip: pack } = await import('fflate');
      const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
      for (const [i, c] of cards.entries()) {
        setZip(i + 1);
        files[`PNG/${two(c.no)}.png`] = [await png(c.svg), { level: 0 }];
        files[`SVG/${two(c.no)}.svg`] = [new TextEncoder().encode(c.svg), { level: 6 }];
      }
      const out = await new Promise<Uint8Array>((ok, no) => pack(files, (e, d) => (e ? no(e) : ok(d))));
      download('테이블톡_QR_33장.zip', out as BlobPart, 'application/zip');
      toast('QR 33장을 저장했어요');
    } catch {
      toast('저장하지 못했어요. 컴퓨터에서 다시 해 주세요', { tone: 'red' });
    } finally {
      setZip(0);
    }
  };
  const rotate = async (no: number | null) => {
    const ok = await confirm({
      title: no ? `${no}번 QR을 새로 만들까요?` : 'QR 33장을 전부 새로 만들까요?',
      body: '지금 붙어 있는 QR은 바로 못 쓰게 돼요. 새로 인쇄해서 바꿔 붙여야 해요.',
      yes: '새로 만들기',
      danger: true,
    });
    if (ok) await run(call('rotate', { no }).then(setData), '새 QR을 만들었어요. 다시 인쇄해 주세요');
  };

  const picked = cards.find((c) => c.no === one);
  return (
    <div className="page plain">
      <Head t="테이블 QR 코드" />
      <div className="qr-layout">
        <div className="qrbar">
          <h2>인쇄 · 저장</h2>
          <p>
            입장 주소
            <b>{site.replace(/^https?:\/\//, '')}</b>
            주소를 바꾸면 QR 코드를 다시 인쇄해야 해요.
          </p>
          <Pick
            label="인쇄 크기"
            v={per}
            set={setPer}
            list={[
              ['4', 'A4 한 장에 4개'],
              ['8', 'A4 한 장에 8개'],
            ]}
          />
          <Toggle on={light} set={setLight} label="흰 배경" note="잉크 절약용" />
          <div className="two">
            <Btn big i="print" disabled={!data} busy={paper} onClick={() => setPaper(true)}>
              {TABLES}장 인쇄
            </Btn>
            <Btn big tone="ink" i="save" disabled={!data || zip > 0} onClick={() => void save()}>
              {zip ? `${zip} / ${TABLES}` : 'ZIP 저장'}
            </Btn>
          </div>
          <p className="qr-tip">ZIP 파일에 PNG와 SVG가 모두 들어 있어요.</p>
        </div>
        <section className="qr-gallery">
          <h2>테이블별 카드</h2>
          <p className="under">카드를 누르면 크게 보거나 한 장씩 저장할 수 있어요.</p>
          <ul className="cards">
            {cards.map((c) => (
              <li key={c.no}>
                <button type="button" aria-label={`${c.no}번 QR 크게 보기`} onClick={() => setOne(c.no)}>
                  <span dangerouslySetInnerHTML={{ __html: c.svg }} />
                  <b>{two(c.no)}</b>
                </button>
              </li>
            ))}
          </ul>
          {data && (
            <button type="button" className="renew" onClick={() => void rotate(null)}>
              <Icon i="undo" />
              QR 전부 새로 만들기
            </button>
          )}
        </section>
      </div>
      {picked && (
        <Sheet close={() => setOne(null)} label={`${picked.no}번 테이블 QR`}>
          <div className="bigcard" dangerouslySetInnerHTML={{ __html: picked.svg }} />
          <Row i="phone" note="새 창에서 손님 화면이 열려요" onClick={() => window.open(`/q/${picked.code}`, '_blank', 'noopener')}>
            이 QR로 들어가 보기
          </Row>
          <Row
            i="save"
            onClick={async () => {
              try {
                download(`테이블톡_QR_${two(picked.no)}.png`, (await png(picked.svg)) as BlobPart, 'image/png');
              } catch {
                toast('저장하지 못했어요', { tone: 'red' });
              }
            }}
          >
            이 카드만 저장
          </Row>
          <Row i="undo" danger note="QR 사진이 밖으로 퍼졌을 때 쓰세요" onClick={() => void rotate(picked.no)}>
            {picked.no}번 QR만 새로 만들기
          </Row>
        </Sheet>
      )}
      {paper && <Paper svgs={cards.map((c) => c.svg)} per={Number(per)} />}
    </div>
  );
}

/** 재단선이 포함된 A4 인쇄 레이아웃 */
function Paper({ svgs, per }: { svgs: string[]; per: number }) {
  const pages = Array.from({ length: Math.ceil(svgs.length / per) }, (_, i) => svgs.slice(i * per, i * per + per));
  return createPortal(
    <div className={`print p${per}`}>
      {pages.map((p, i) => (
        <section key={i}>
          {p.map((s, j) => (
            <div key={j} dangerouslySetInnerHTML={{ __html: s }} />
          ))}
        </section>
      ))}
    </div>,
    document.body,
  );
}
