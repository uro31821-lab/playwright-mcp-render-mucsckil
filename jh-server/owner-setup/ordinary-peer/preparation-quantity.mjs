import {splitReceiptRequest} from './pickup-question.mjs';

export function pickupIntent(question){
  return /수령|배부|창구|픽업|어디.{0,30}받|받.{0,12}(곳|장소|위치|어디)|찾아가/u.test(question.replace(/\s+/gu,''));
}

// Only a single explicit, homogeneous quantity. Never count pending stock as received.
export function shortage(question){
  const s=splitReceiptRequest(question).pickupQuestion.trim().replace(/\s+/gu,' ');
  const m=/^필요(?:량| 수량)? ?([0-9]{1,15}) ?개,? ?(?:실입고|실제 입고) ?([0-9]{1,15}) ?개,? ?(?:입고 )?예정 ?([0-9]{1,15}) ?개(?:면|라면|일 때|일 경우)?[,]? ?(?:지금 |현재 )?부족(?:량| 수량)(?:은|은 얼마|은 몇 개)?[?.!]?$/u.exec(s);
  if(!m)return null;
  const [,need,received,planned]=m.map(Number);
  const now=Math.max(0,need-received);
  return {operation:'supply_shortage',text:'실제 부족량은 '+now+'개입니다. 예정분까지 입고되면 '+Math.max(0,now-planned)+'개가 부족합니다.'};
}
