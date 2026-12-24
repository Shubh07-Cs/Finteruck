const badge = document.getElementById('badge');
const chips = document.getElementById('chips');
const opener = document.getElementById('opener');
const cues = document.getElementById('cues');

window.cueAPI?.onCueUpdate((data) => {
  if (!data) return;
  if (data.state) {
    badge.className = `badge ${data.state}`;
    badge.textContent = data.state === 'ready' ? 'READY' : data.state === 'drafting' ? 'DRAFTING' : data.state === 'draft_ready' ? 'DRAFT' : data.state === 'pivoted' ? 'PIVOT' : 'T=0 CUE';
  }
  if (data.memory?.chips) {
    chips.innerHTML = data.memory.chips.map((c) => {
      const span = document.createElement('span');
      span.className = 'chip';
      span.textContent = c;
      return span.outerHTML;
    }).join('');
  }
  if (data.opener !== undefined) opener.textContent = data.opener || 'Waiting for question…';
  if (Array.isArray(data.cues)) cues.textContent = data.cues.join('  •  ');
});
