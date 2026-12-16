/* Conflict Outlook tab: renders data/forecast.json (built by scripts/build_forecast.py). */
(()=>{
  'use strict';
  const q=s=>document.querySelector(s);
  const esc=s=>String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
  const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const LONG=['January','February','March','April','May','June','July','August','September','October','November','December'];
  const mLabel=k=>{const [y,m]=k.split('-');return `${MONTHS[+m-1]} ${y}`};
  const mLong=k=>{const [y,m]=k.split('-');return `${LONG[+m-1]} ${y}`};
  const fmt=v=>v==null?'—':Math.round(v).toLocaleString('en-US');
  const ui={measure:'deaths',data:null,loaded:false};
  const NOUN={deaths:'deaths',events:'events'};
  const STATUS={past:'already over, not yet in UCDP data',current:'this month',upcoming:'coming month'};

  function headlineItem(items){return items.find(i=>i.status==='current')||items.find(i=>i.status==='upcoming')||items[items.length-1]}

  function chart(block){
    const hist=block.history.slice(-24);
    const fc=block.forecast[ui.measure]||[];
    const W=640,H=230,L=48,R=12,T=14,B=30;
    const n=hist.length+fc.length;
    const x=i=>L+(W-L-R)*(n<=1?0:i/(n-1));
    const top=Math.max(1,...hist.map(h=>h[ui.measure]),...fc.map(f=>f.p90));
    const step=niceStep(top/4);const yMax=Math.ceil(top/step)*step;
    const y=v=>T+(H-T-B)*(1-v/yMax);
    let g='';
    for(let v=0;v<=yMax+1e-9;v+=step){g+=`<line class="fc-grid" x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}"/><text class="fc-axis" x="${L-6}" y="${y(v)+4}" text-anchor="end">${fmt(v)}</text>`}
    const all=[...hist.map(h=>h.month),...fc.map(f=>f.month)];
    all.forEach((m,i)=>{if(m.endsWith('-01')||i===0||i===all.length-1){g+=`<text class="fc-axis" x="${x(i)}" y="${H-10}" text-anchor="${i===0?'start':i===all.length-1?'end':'middle'}">${mLabel(m)}</text>`}});
    const h0=hist.length-1;
    const band=(lo,hi)=>{const pts=[[h0,hist[h0][ui.measure]],...fc.map((f,i)=>[h0+1+i,f[hi]])];const back=[...fc.map((f,i)=>[h0+1+i,f[lo]])].reverse();return [...pts,...back,[h0,hist[h0][ui.measure]]].map(([i,v])=>`${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')};
    g+=`<polygon class="fc-band80" points="${band('p10','p90')}"/><polygon class="fc-band50" points="${band('p25','p75')}"/>`;
    g+=`<line class="fc-divider" x1="${x(h0)}" x2="${x(h0)}" y1="${T}" y2="${H-B}"/><text class="fc-axis" x="${x(h0)+5}" y="${T+10}">forecast →</text>`;
    g+=`<polyline class="fc-hist" points="${hist.map((h,i)=>`${x(i).toFixed(1)},${y(h[ui.measure]).toFixed(1)}`).join(' ')}"/>`;
    g+=`<polyline class="fc-median" points="${[[h0,hist[h0][ui.measure]],...fc.map((f,i)=>[h0+1+i,f.p50])].map(([i,v])=>`${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`;
    const tips=[];
    hist.forEach((h,i)=>tips.push({i,html:`<strong>${mLong(h.month)}</strong><br>UCDP recorded: ${fmt(h[ui.measure])} ${NOUN[ui.measure]}`}));
    fc.forEach((f,j)=>tips.push({i:h0+1+j,html:`<strong>${mLong(f.month)}</strong> <em>(${STATUS[f.status]})</em><br>Most likely: ${fmt(f.p50)}<br>Half the time between ${fmt(f.p25)} and ${fmt(f.p75)}<br>8 times in 10 between ${fmt(f.p10)} and ${fmt(f.p90)}`}));
    const hw=(W-L-R)/Math.max(1,n-1);
    tips.forEach(t=>{g+=`<rect class="fc-hit" data-tip="${esc(t.html)}" data-x="${x(t.i)}" x="${x(t.i)-hw/2}" y="${T}" width="${hw}" height="${H-T-B}"/>`});
    return `<div class="fc-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(block.country)} monthly ${NOUN[ui.measure]}, recorded and forecast">${g}<line class="fc-cross" x1="0" x2="0" y1="${T}" y2="${H-B}" style="display:none"/></svg><div class="fc-tip" hidden></div></div>`;
  }

  function niceStep(raw){const p=Math.pow(10,Math.floor(Math.log10(Math.max(raw,1))));for(const m of [1,2,2.5,5,10]){if(m*p>=raw)return m*p}return 10*p}

  function card(block){
    const fc=block.forecast[ui.measure]||[];
    const head=headlineItem(fc);
    const avg=block[`${ui.measure}_12m_avg`];
    const recent=block[`${ui.measure}_3m_avg`];
    const trend=recent>avg*1.15?'higher than':recent<avg*0.85?'lower than':'close to';
    const rows=[...block.history.slice(-12).map(h=>`<tr><td>${mLabel(h.month)}</td><td>Recorded</td><td>${fmt(h[ui.measure])}</td><td></td><td></td></tr>`),
      ...fc.map(f=>`<tr><td>${mLabel(f.month)}</td><td>Forecast (${STATUS[f.status]})</td><td>${fmt(f.p50)}</td><td>${fmt(f.p25)}–${fmt(f.p75)}</td><td>${fmt(f.p10)}–${fmt(f.p90)}</td></tr>`)].join('');
    const types=Object.entries(block.by_type_12m||{}).map(([k,v])=>`${esc(k)} ${fmt(v)}`).join(' · ');
    return `<section class="panel fc-card${block.country==='Central Sahel'?' fc-total':''}">
      <div class="panelhead"><div><span class="eyebrow">${esc(block.country==='Central Sahel'?'Mali + Burkina Faso + Niger':'Country')}</span><h2>${esc(block.country)}</h2></div><span class="methodpill">${esc(mLong(head.month))}</span></div>
      <p class="fc-headline">Most likely about <strong>${fmt(head.p50)}</strong> ${NOUN[ui.measure]} in ${esc(mLong(head.month))}. There is roughly an 8 in 10 chance the UCDP count lands between <strong>${fmt(head.p10)}</strong> and <strong>${fmt(head.p90)}</strong>.</p>
      <p class="fc-sub">The last 3 recorded months averaged ${fmt(recent)} a month, ${trend} the past year's ${fmt(avg)}.</p>
      ${chart(block)}
      <div class="fc-legend"><span><i class="fc-key fc-key-hist"></i>Recorded by UCDP</span><span><i class="fc-key fc-key-med"></i>Most likely</span><span><i class="fc-key fc-key-50"></i>Half the time</span><span><i class="fc-key fc-key-80"></i>8 times in 10</span></div>
      <details class="chart-data-details"><summary>SHOW EXACT VALUES</summary><div class="fc-table-wrap"><table class="fc-table"><thead><tr><th>Month</th><th>Kind</th><th>Value / most likely</th><th>Half the time</th><th>8 in 10</th></tr></thead><tbody>${rows}</tbody></table>${types?`<p class="note">Deaths in the last 12 recorded months by kind of violence: ${types}.</p>`:''}</div></details>
    </section>`;
  }

  function trackRecord(d){
    const tr=d.track_record||{};
    const rows=['deaths','events'].flatMap(t=>(tr[t]||[]).map(r=>`<tr><td>${t==='deaths'?'Deaths':'Events'}</td><td>${r.horizon} month${r.horizon>1?'s':''}</td><td>${r.mae_model}</td><td>${r.mae_last_month}</td><td>${r.mae_12m_average}</td><td>${Math.round(r.coverage_80*100)}%</td><td>${Math.round(r.coverage_50*100)}%</td></tr>`)).join('');
    const s=tr.surge;
    const surge=s?`<p class="note">We also tested a warning for "surge" months (deaths at least double the past year's monthly average). On the same test months it did no better than always saying the usual rate of ${Math.round(s.observed_rate*100)}% (error score ${s.brier} against ${s.brier_constant_rate}), so the site does not show one.</p>`:'';
    const sb=(d.scoreboard||[]);
    const live=sb.length?(()=>{const inside=sb.filter(r=>r.inside_80).length;return `<p class="fc-sub">Live record: of ${sb.length} forecasts published here whose month UCDP has since recorded, ${inside} (${Math.round(inside/sb.length*100)}%) landed inside the 8-in-10 range.</p><details class="chart-data-details"><summary>SHOW EVERY SCORED FORECAST</summary><div class="fc-table-wrap"><table class="fc-table"><thead><tr><th>Month</th><th>Country</th><th>Measure</th><th>Forecast</th><th>8 in 10 range</th><th>Recorded</th><th>Inside?</th></tr></thead><tbody>${sb.slice().reverse().map(r=>`<tr><td>${mLabel(r.month)}</td><td>${esc(r.country)}</td><td>${esc(r.target)}</td><td>${fmt(r.median)}</td><td>${fmt(r.low80)}–${fmt(r.high80)}</td><td>${fmt(r.actual)}</td><td>${r.inside_80?'Yes':'No'}</td></tr>`).join('')}</tbody></table></div></details>`})():`<p class="fc-sub">Live record: no published forecast has been checked yet. Each forecast is saved the first time it is shown and scored once UCDP publishes that month, so this fills in over the coming months.</p>`;
    const c80=['deaths','events'].flatMap(t=>tr[t]||[]).map(r=>r.coverage_80);
    const avg80=c80.length?c80.reduce((a,b)=>a+b,0)/c80.length:null;
    const cautious=avg80==null?'':avg80>0.86?` On these months the 8-in-10 ranges held ${Math.round(avg80*100)}% of the time on average, so they have been on the cautious (wide) side.`:avg80<0.74?` On these months the 8-in-10 ranges held only ${Math.round(avg80*100)}% of the time on average, so treat them as too narrow.`:'';
    return `<section class="panel fullspan"><span class="eyebrow">How good is it?</span><h2>Track record</h2>
      <p class="fc-sub">Average miss per country and month on held-out months (${esc(mLabel(tr.holdout?.from||''))} to ${esc(mLabel(tr.holdout?.to||''))}), compared with two simple rules. The ranges were set without looking at these months. A good 8-in-10 range holds about 80% of the time.${cautious}</p>
      <div class="fc-table-wrap"><table class="fc-table"><thead><tr><th>Measure</th><th>Months ahead</th><th>This model</th><th>"Same as last month"</th><th>"Past-year average"</th><th>8-in-10 range held</th><th>Half-the-time range held</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${surge}${live}</section>`;
  }

  function sicaPanel(d){
    const sc=d.sica_counts||{};const tot=sc['Central Sahel']||{};
    const months=Object.keys(tot).filter(m=>m>d.data_through).sort();
    if(!months.length)return '';
    const cs=['Mali','Burkina Faso','Niger','Central Sahel'];
    return `<section class="panel fullspan"><span class="eyebrow">Early signal, not used by the model</span><h2>What SICA has mapped since UCDP's last month</h2>
      <div class="fc-table-wrap"><table class="fc-table"><thead><tr><th>Month</th>${cs.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${months.map(m=>`<tr><td>${mLabel(m)}</td>${cs.map(c=>`<td>${fmt((sc[c]||{})[m]||0)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="note">These are SICA's own mapped events, from its live feed. They are not comparable with UCDP counts: SICA includes non-violent security events, and its numbers rise or fall with how many sources it reads, so they are not fed into the forecast. Use them to spot a month that may break from the forecast.</p></section>`;
  }

  function render(){
    const root=q('#forecastRoot');if(!root)return;
    const d=ui.data;
    if(!d){root.innerHTML='<section class="panel fullspan"><p class="fc-sub">The Conflict Outlook has not been built yet. It appears after the next collection run.</p></section>';return}
    const fc=d.countries[0]?.forecast?.deaths||[];
    const stale=fc.length&&fc.every(f=>f.status==='past');
    const cand=d.candidate_months||[];
    const warn=stale?`<div class="coverage-warning fc-warn">UCDP data on this site currently ends in ${esc(mLong(d.data_through))}, so every month forecast here is already over. The newer preliminary data could not be loaded${(d.months_waiting_on_gap||[]).length?` (it has ${d.months_waiting_on_gap.map(mLabel).join(', ')} but not the months before)`:''}. The forecast updates on its own once it can.</div>`:'';
    root.innerHTML=`
      <section class="panel fullspan fc-intro">
        <span class="eyebrow">Conflict Outlook · Experimental</span>
        <h2>How much violence is UCDP likely to record in the coming months?</h2>
        <p class="fc-sub">Forecasts of organized-violence events and deaths per month for Mali, Burkina Faso and Niger, based on the Uppsala Conflict Data Program (UCDP). Data through <strong>${esc(mLong(d.data_through))}</strong>${cand.length?` (from ${esc(mLabel(cand[0]))} on, UCDP's preliminary monthly data, which UCDP may still revise)`:''}. Updated ${esc(new Date(d.generated_at).toUTCString().slice(5,16))}.</p>
        <ul class="fc-read">
          <li>This is a statistical baseline, not an intelligence assessment. It says what the recent pattern implies and does not know about upcoming offensives, elections, rainy seasons or negotiations.</li>
          <li>Read the ranges, not just the middle number. Month to month, deaths in the Sahel swing widely, and a single massacre can double a month.</li>
          <li>Counts are what UCDP will record, which is usually below the true toll.</li>
        </ul>
        ${warn}
        <div class="filterbar fc-measure" role="group" aria-label="Measure"><button class="filter${ui.measure==='deaths'?' active':''}" data-fc-measure="deaths">Deaths</button><button class="filter${ui.measure==='events'?' active':''}" data-fc-measure="events">Events</button></div>
      </section>
      <div class="fc-grid">${[...d.countries].sort((a,b)=>(b.country==='Central Sahel')-(a.country==='Central Sahel')).map(card).join('')}</div>
      ${trackRecord(d)}
      ${sicaPanel(d)}
      <section class="panel fullspan"><span class="eyebrow">Method and sources</span><h2>How the forecast is made</h2>
        <p class="fc-sub"><strong>${esc(d.model?.name)}.</strong> ${esc(d.model?.rule)} This simple rule was chosen because, tested month by month on 2017–2025, it missed by less than carrying last month forward, longer or shorter averages, and exponential smoothing. ${esc(d.model?.ranges)}</p>
        <p class="fc-sub">Each forecast is saved the first time it is published and never edited, and is scored once UCDP records the month. The Track record panel shows the results.</p>
        <p class="note">Data: ${esc(d.sources?.final)} (final data through ${esc(mLong(d.final_data_through))}) and the ${esc(d.sources?.candidate)}, ${esc(d.sources?.license)}. ${(d.sources?.citations||[]).map(esc).join(' ')} <a href="${esc(d.sources?.url)}" target="_blank" rel="noopener">ucdp.uu.se/downloads</a></p>
      </section>`;
    root.querySelectorAll('[data-fc-measure]').forEach(b=>b.onclick=()=>{ui.measure=b.dataset.fcMeasure;render()});
    root.querySelectorAll('.fc-chart').forEach(wireTips);
  }

  function wireTips(box){
    const tip=box.querySelector('.fc-tip'),cross=box.querySelector('.fc-cross'),svg=box.querySelector('svg');
    box.querySelectorAll('.fc-hit').forEach(r=>{
      const show=()=>{tip.innerHTML=r.dataset.tip;tip.hidden=false;const xv=+r.dataset.x;cross.setAttribute('x1',xv);cross.setAttribute('x2',xv);cross.style.display='';const vb=svg.viewBox.baseVal.width;const px=xv/vb*box.clientWidth;tip.style.left=`${Math.min(Math.max(px>box.clientWidth/2?px-202:px+12,0),box.clientWidth-190)}px`};
      r.addEventListener('mouseenter',show);r.addEventListener('focus',show);
      r.addEventListener('mouseleave',()=>{tip.hidden=true;cross.style.display='none'});
    });
  }

  async function load(){
    if(ui.loaded)return;ui.loaded=true;
    try{const r=await fetch(`./data/forecast.json?t=${Date.now()}`,{cache:'no-store'});if(r.ok)ui.data=await r.json()}catch(_){ui.data=null}
    render();
  }

  document.addEventListener('click',e=>{const t=e.target.closest('.tab[data-view="forecast"]');if(t)load()});
  if(location.hash==='#forecast'){const t=q('.tab[data-view="forecast"]');if(t)setTimeout(()=>t.click(),0)}
  window.SICAForecast={load,render};
})();
