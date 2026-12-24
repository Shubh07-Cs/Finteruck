// ============================================================================
// BRAIN 0: INSTANT LOCAL MEMORY ENGINE (<5ms, 0 API calls, 0% hallucination)
// - Parses background context / resume into structured Memory Cards
// - Extracts exact metrics/dates/tech chips for instant recall
// - Smart Question / Filler Gate (saves RPM slots from "okay/cool/sure")
// - Context Slicer (~400-token targeted slice for Brain 1 Speculative Opener)
// - Pivot Detector (compares speculative transcript vs final transcript)
// - Pre-cached Follow-Up Matcher (0.00s hit when interviewer asks predicted Q)
// ============================================================================

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'i', 'me', 'my', 'you', 'your', 'we', 'our', 'they', 'their', 'it', 'its',
  'this', 'that', 'these', 'those', 'of', 'in', 'on', 'at', 'to', 'for',
  'with', 'by', 'from', 'as', 'about', 'into', 'like', 'through', 'after',
  'over', 'between', 'out', 'against', 'during', 'without', 'before', 'under',
  'and', 'or', 'but', 'if', 'then', 'so', 'because', 'while', 'when', 'where',
  'how', 'what', 'why', 'which', 'who', 'whom', 'can', 'could', 'would',
  'should', 'do', 'does', 'did', 'have', 'has', 'had', 'will', 'just', 'very',
  'really', 'also', 'some', 'any', 'more', 'most', 'much', 'many', 'tell',
  'explain', 'walk', 'describe', 'give', 'show', 'talk', 'please', 'okay',
  'ok', 'yes', 'no', 'yeah', 'yep', 'um', 'uh', 'hmm', 'well', 'right',
]);

const FILLER_PATTERNS = [
  /^(ok|okay|alright|right|sure|cool|great|nice|awesome|good|fine|perfect|got it|makes sense|i see|fair enough|understood|thank you|thanks|sounds good|no problem|yeah|yep|yup|hmm+|uh+|um+)[\s.,!?]*$/i,
  /^(one second|just a second|hold on|give me a (sec|second|moment)|let me think|let me check|one moment)[\s.,!?]*$/i,
  /^(can you hear me|am i audible|is my screen visible|can you see my screen|are you there|hello|hi|hey)[\s.,!?]*$/i,
  /^(moving on|let's move on|next question|all right|okay so|so yeah)[\s.,!?]*$/i,
];

const QUESTION_STARTERS = /\b(what|why|how|when|where|which|who|can you|could you|would you|will you|do you|did you|have you|are you|is there|explain|walk me through|describe|compare|difference between|tell me|implement|write|code|solve|optimize|debug|design|build|show me|give me|talk about|elaborate|clarify|measure|evaluate|handle|prevent|scale|deploy|test)\b/i;

const PIVOT_MARKERS = /\b(actually|instead|never mind|nevermind|forget that|skip that|wait no|sorry i meant|rather than|scratch that|on second thought|different question|switch to|not that)\b/i;

const INTRO_OR_HR_PATTERN = /\b(introduce yourself|tell me about yourself|about you|your background|education|college|university|lpu|cgpa|percentage|10th|12th|notice period|joining|immediate|relocate|location|preferred location|ctc|salary|stipend|expected|experience level|fresher|strength|weakness|why should we hire|where do you see)\b/i;

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+.#/\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[-./]+|[-./]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function unique(arr) {
  return [...new Set(arr.filter(Boolean))];
}

function extractMetrics(text) {
  const matches = [];
  const patterns = [
    /\b\d+(?:\.\d+)?%\s*(?:to|→|->)\s*\d+(?:\.\d+)?%/gi,
    /\b\d+(?:\.\d+)?\s*(?:vs\.?|versus)\s*\d+(?:\.\d+)?\b/gi,
    /\b\d{1,3}(?:,\d{3})+\s+(?:of|\/)\s+\d{1,3}(?:,\d{3})+\b/gi,
    /\b\d+\s*\/\s*\d+\b/g,
    /\b\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?\s*(?:to|→|->)\s*\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?\b/g,
    /\b~?\d+(?:\.\d+)?[KMB]\+?\s+(?:chunks|pairs|records|rows|users|queries|questions|samples|docs|plots)?/gi,
    /\b\d+(?:\.\d+)?\s*(?:CGPA|%)\b/gi,
    /\b(?:100|30|6|4|3|2)\+\s*(?:problems|platforms|roles|agents)?/gi,
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4}\s*[-–]\s*(?:Present|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})/gi,
    /\b0\s*Days\b/gi,
  ];
  for (const re of patterns) {
    const found = text.match(re) || [];
    for (const item of found) {
      const clean = item.trim().replace(/\s+/g, ' ');
      if (clean.length >= 2 && clean.length <= 42) {
        matches.push(clean);
      }
    }
  }
  return unique(matches).slice(0, 6);
}

function extractTech(text) {
  const techMatch = text.match(/Tech(?:\s+Stack)?:\s*([^\n]+(?:\n\s{2,4}[^\n]+)?)/i);
  if (!techMatch) return [];
  return techMatch[1]
    .replace(/\s+/g, ' ')
    .replace(/\.$/, '')
    .split(/,\s*/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 36)
    .slice(0, 8);
}

class LocalMemory {
  constructor() {
    this.rawText = '';
    this.bioLine = '';
    this.cards = [];
    this.allKeywords = new Set();
  }

  load(text) {
    this.rawText = String(text || '').trim();
    this.cards = [];
    this.bioLine = '';
    this.allKeywords = new Set();

    if (!this.rawText) return 0;

    // Extract concise 1-line bio from Personal / Summary
    const nameMatch = this.rawText.match(/Full Name:\s*([^\n]+)/i);
    const degreeMatch = this.rawText.match(/Degree:\s*([^\n]+)/i);
    const cgpaMatch = this.rawText.match(/Score:\s*([^\n]*CGPA[^\n]*)/i);
    const bioParts = [
      nameMatch?.[1]?.trim(),
      degreeMatch?.[1]?.trim(),
      cgpaMatch?.[1]?.trim(),
    ].filter(Boolean);
    this.bioLine = bioParts.join(' | ') || this.rawText.split('\n').slice(0, 2).join(' ').slice(0, 180);

    // 1. Parse numbered project blocks: "1) Title — ..."
    const projectRegex = /(?:^|\n)(\d{1,2}\)\s+[^\n]+(?:\n(?!\d{1,2}\)\s+|-{5,}|={5,}).*)*)/g;
    let m;
    while ((m = projectRegex.exec(this.rawText)) !== null) {
      const block = m[1].trim();
      const firstLine = block.split('\n')[0];
      const title = firstLine.replace(/^\d{1,2}\)\s+/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
      this._addCard(`proj_${this.cards.length}`, title, 'project', block);
    }

    // 2. Parse lettered experience blocks: "A. Role — Company"
    const expRegex = /(?:^|\n)([A-Z]\.\s+[^\n]+(?:\n(?![A-Z]\.\s+|-{5,}|={5,}).*)*)/g;
    while ((m = expRegex.exec(this.rawText)) !== null) {
      const block = m[1].trim();
      const title = block.split('\n')[0].replace(/^[A-Z]\.\s+/, '').trim();
      this._addCard(`exp_${this.cards.length}`, title, 'experience', block);
    }

    // 3. Parse named major sections (Personal/HR, Skills, Certifications, Achievements)
    const sectionRegex = /-{5,}\n([^\n]+)\n-{5,}\n([\s\S]*?)(?=\n-{5,}|\n={5,}|$)/g;
    while ((m = sectionRegex.exec(this.rawText)) !== null) {
      const header = m[1].trim();
      const body = m[2].trim();
      if (/PROJECTS|EXPERIENCE|POSITIONING|REMINDERS/i.test(header)) continue;
      const type = /PERSONAL|ACADEMIC|HR/i.test(header)
        ? 'hr'
        : /SKILLS/i.test(header)
          ? 'skills'
          : /CERT/i.test(header)
            ? 'cert'
            : 'hr';
      this._addCard(`sec_${this.cards.length}`, header.replace(/^\d+\.\s*/, ''), type, body);
    }

    // Fallback for generic/unstructured resumes: chunk by blank lines or markdown headings
    if (this.cards.length === 0) {
      const chunks = this.rawText.split(/\n(?=#{1,3}\s+)|\n{2,}/).map((c) => c.trim()).filter((c) => c.length > 30);
      chunks.slice(0, 20).forEach((chunk, idx) => {
        const title = chunk.split('\n')[0].replace(/^#+\s*/, '').slice(0, 64);
        this._addCard(`chunk_${idx}`, title, 'project', chunk);
      });
    }

    return this.cards.length;
  }

  _addCard(id, title, type, body) {
    const metrics = extractMetrics(body);
    const tech = extractTech(body);
    const titleTokens = new Set(tokenize(title));
    const techTokens = new Set(tokenize(tech.join(' ')));
    const bodyTokens = new Set(tokenize(body));

    // Also add concise alias boosts for common spoken shorthand
    const lowerTitle = title.toLowerCase();
    const aliases = [];
    if (lowerTitle.includes('plotlineage')) aliases.push('land', 'survey', 'bihar', 'map', 'cadastral', 'revisional', 'plot', 'tesseract', 'orb', 'ransac', 'ecc', 'optical', 'flow', 'gopalganj');
    if (lowerTitle.includes('indian law')) aliases.push('law', 'legal', 'bns', 'bnss', 'bsa', 'ipc', 'qwen', 'qlora', 'lora', 'bm25', 'bge-m3', 'hindi', 'hybrid', 'rag', 'citation', 'gradio', 'kaggle');
    if (lowerTitle.includes('hims')) aliases.push('hospital', 'patient', 'bed', 'double', 'booking', 'rbac', 'billing', 'discharge', 'nextjs', 'postgresql', 'postgres', 'partial', 'unique', 'locking', 'httponly', 'bcrypt');
    if (lowerTitle.includes('debate')) aliases.push('multi-agent', 'multiagent', 'agent', 'proponent', 'critic', 'judge', 'synthesizer', 'anthropic', 'rebuttal', 'harness', 'llm-as-judge');
    if (lowerTitle.includes('collaborative')) aliases.push('editor', 'crdt', 'yjs', 'socket.io', 'websocket', 'ecs', 'alb', 'docker', 'concurrent', 'conflict');
    if (lowerTitle.includes('docreader')) aliases.push('document', 'idp', 'ml kit', 'mupdf', 'apache', 'poi', 'android', 'pdf', 'docx', 'csv');
    if (lowerTitle.includes('helpdesk')) aliases.push('ticket', 'it', 'angular', 'spring', 'boot', 'java', 'jwt', 'aws');
    if (lowerTitle.includes('insurance')) aliases.push('policy', 'minilm', 'chromadb', 'chroma', 'llama', 'hugging', 'face', 'rag', 'citation');
    if (lowerTitle.includes('simpcrick')) aliases.push('cricket', 'game', 'vite', 'mongodb', 'react', 'express');
    if (lowerTitle.includes('stackoverflow')) aliases.push('survey', 'power bi', 'tableau', 'excel', 'dashboard', 'sql', 'salary');
    if (lowerTitle.includes('zetheta')) aliases.push('internship', 'intern', 'sap', 'erp', 'loan', 'mortgage', 'dax', 'forecasting', 'financial', 'reconciled');
    if (lowerTitle.includes('scaler')) aliases.push('rlhf', 'dreamliner', 'paid', '30');
    if (lowerTitle.includes('outlier')) aliases.push('outlier', 'evaluator', 'trainer', 'math');
    if (type === 'hr') aliases.push('cgpa', 'percentage', '10th', '12th', 'notice', 'immediate', 'relocate', 'ctc', 'salary', 'stipend', 'lpu', 'jalandhar', 'gopalganj', 'patna', 'introduce', 'yourself', 'fresher', 'degree', 'btech');

    const aliasTokens = new Set(tokenize(aliases.join(' ')));
    for (const t of [...titleTokens, ...techTokens, ...aliasTokens]) {
      this.allKeywords.add(t);
    }

    this.cards.push({
      id,
      title,
      shortTitle: title.split(/\s+[—–-]\s+/)[0].trim().slice(0, 38),
      type,
      body,
      metrics,
      tech,
      titleTokens,
      techTokens,
      aliasTokens,
      bodyTokens,
    });
  }

  recall(query, maxCards = 2) {
    const start = Date.now();
    const q = String(query || '').trim();
    if (!q || this.cards.length === 0) {
      return { cards: [], chips: [], latencyMs: 0, topScore: 0 };
    }

    const qLower = q.toLowerCase();
    const qTokens = unique(tokenize(q));
    const isIntroHr = INTRO_OR_HR_PATTERN.test(q);

    const scored = this.cards.map((card) => {
      let score = 0;

      // Strong boost if short title is explicitly spoken
      if (card.shortTitle.length >= 4 && qLower.includes(card.shortTitle.toLowerCase())) {
        score += 12;
      }

      if (isIntroHr && card.type === 'hr') {
        score += 7;
      }

      for (const tok of qTokens) {
        if (card.titleTokens.has(tok)) score += 4.5;
        else if (card.aliasTokens.has(tok)) score += 3.2;
        else if (card.techTokens.has(tok)) score += 2.4;
        else if (card.bodyTokens.has(tok)) score += 1.0;
      }

      return { card, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const hits = scored.filter((s) => s.score >= 3.0).slice(0, maxCards);

    const chips = [];
    for (const h of hits) {
      for (const metric of h.card.metrics) chips.push(metric);
      for (const tech of h.card.tech.slice(0, 3)) chips.push(tech);
    }

    return {
      cards: hits.map((h) => ({
        id: h.card.id,
        title: h.card.shortTitle,
        fullTitle: h.card.title,
        type: h.card.type,
        metrics: h.card.metrics,
        tech: h.card.tech.slice(0, 6),
        excerpt: h.card.body.slice(0, 650),
        score: Number(h.score.toFixed(1)),
      })),
      chips: unique(chips).slice(0, 7),
      topScore: hits[0]?.score || 0,
      latencyMs: Date.now() - start,
    };
  }

  sliceContextForFastLane(query, maxChars = 1900) {
    if (!this.rawText) return '';
    const recalled = this.recall(query, 2);
    const parts = [];
    if (this.bioLine) {
      parts.push(`Candidate: ${this.bioLine}`);
    }
    if (recalled.cards.length > 0) {
      for (const c of recalled.cards) {
        parts.push(`[${c.fullTitle}]\n${c.excerpt}`);
      }
    } else {
      // No specific card matched: send compact top summary
      parts.push(this.rawText.slice(0, Math.min(1200, maxChars)));
    }
    return parts.join('\n\n').slice(0, maxChars);
  }

  classifyUtterance(text) {
    const clean = String(text || '').trim();
    const rawWords = clean.split(/\s+/).filter(Boolean);
    const wordCount = rawWords.length;

    if (!clean || wordCount === 0) {
      return { send: false, kind: 'filler', reason: 'empty', wordCount: 0 };
    }

    for (const pat of FILLER_PATTERNS) {
      if (pat.test(clean)) {
        return { send: false, kind: 'filler', reason: 'backchannel', wordCount };
      }
    }

    const contentTokens = tokenize(clean);
    const hasQuestionMark = clean.includes('?');
    const hasQuestionStarter = QUESTION_STARTERS.test(clean);
    const hasKnownKeyword = contentTokens.some((t) => this.allKeywords.has(t));

    if (wordCount <= 2 && !hasQuestionMark) {
      return {
        send: false,
        kind: hasKnownKeyword ? 'topic_hint' : 'filler',
        reason: 'too_short',
        wordCount,
      };
    }

    if (hasQuestionMark || hasQuestionStarter) {
      return { send: true, kind: hasQuestionMark ? 'question' : 'task', reason: 'interrogative_or_task', wordCount };
    }

    if (contentTokens.length >= 5) {
      return { send: true, kind: 'question', reason: 'substantive_statement', wordCount };
    }

    return {
      send: false,
      kind: hasKnownKeyword ? 'topic_hint' : 'filler',
      reason: 'low_signal',
      wordCount,
    };
  }

  shouldFireSpeculative(text, minWords = 6) {
    const cls = this.classifyUtterance(text);
    if (!cls.send) return false;
    if (cls.wordCount < minWords) return false;
    // Wait one beat if sentence barely hit minWords and ends on a dangling preposition/conjunction
    if (cls.wordCount < minWords + 2 && /\b(and|or|the|a|an|of|to|in|for|with|that|how)\s*$/i.test(text)) {
      return false;
    }
    return true;
  }

  detectPivot(draftText, finalText) {
    const d = String(draftText || '').trim();
    const f = String(finalText || '').trim();
    if (!d) return { pivoted: false, overlap: 0, reason: 'no_draft' };

    // Extract newly spoken tail after the draft prefix
    const tail = f.toLowerCase().startsWith(d.toLowerCase().slice(0, Math.min(20, d.length)))
      ? f.slice(d.length)
      : f;

    if (PIVOT_MARKERS.test(tail)) {
      return { pivoted: true, overlap: 0, reason: 'pivot_marker' };
    }

    const dTokens = new Set(tokenize(d));
    const fTokens = new Set(tokenize(f));
    if (dTokens.size === 0 || fTokens.size === 0) {
      return { pivoted: false, overlap: 1, reason: 'empty_tokens' };
    }

    let shared = 0;
    for (const t of dTokens) {
      if (fTokens.has(t)) shared += 1;
    }
    const recallOfDraft = shared / dTokens.size;
    const newTokensCount = fTokens.size - shared;

    // If speaker kept almost all draft tokens AND didn't dump an entire second question on top
    if (recallOfDraft < 0.65) {
      return { pivoted: true, overlap: Number(recallOfDraft.toFixed(2)), reason: 'low_overlap' };
    }
    if (newTokensCount >= Math.max(8, dTokens.size * 1.4)) {
      return { pivoted: true, overlap: Number(recallOfDraft.toFixed(2)), reason: 'major_extension' };
    }

    return { pivoted: false, overlap: Number(recallOfDraft.toFixed(2)), reason: 'aligned' };
  }

  matchFollowUpCache(finalText, cachedItems = []) {
    const cacheNoise = new Set([
      'use', 'using', 'used', 'combine', 'only', 'alone', 'instead', 'rather',
      'prefer', 'choose', 'chose', 'pick', 'better', 'help', 'helps', 'work',
      'works', 'make', 'makes', 'versus', 'vs', 'plain', 'simple', 'simply',
    ]);
    const filterKey = (text) => unique(tokenize(text).filter((t) => !cacheNoise.has(t)));
    const qTokens = filterKey(finalText);
    if (qTokens.length < 2 || !Array.isArray(cachedItems) || cachedItems.length === 0) {
      return null;
    }

    let best = null;
    let bestScore = 0;
    for (const item of cachedItems) {
      const cTokens = filterKey(item.question);
      if (cTokens.length < 2) continue;
      const cSet = new Set(cTokens);
      let overlap = 0;
      for (const t of qTokens) {
        if (cSet.has(t)) overlap += 1;
      }
      const jaccard = overlap / Math.max(1, new Set([...qTokens, ...cTokens]).size);
      const coverage = overlap / Math.min(qTokens.length, cTokens.length);
      const score = jaccard * 0.45 + coverage * 0.55;
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }

    if (best && bestScore >= 0.52) {
      return { ...best, matchScore: Number(bestScore.toFixed(2)) };
    }
    return null;
  }
}

module.exports = LocalMemory;
