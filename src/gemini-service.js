// ============================================================================
// GEMINI AI SERVICE - Invisibrain AI Assistant
// ============================================================================
// Rate limits: 15 RPM (free tier), 1M tokens/day
// Configured for: 10 RPM to be safe (6 seconds between requests)
// ============================================================================

const { GoogleGenerativeAI } = require('@google/generative-ai');

// ============================================================================
// PROMPT TEMPLATES
// ============================================================================

const PROMPTS = {
    // Main screenshot analysis prompt
    SCREENSHOT_ANALYSIS: (contextString, additionalContext) => `
You are Invisibrain, an expert programming assistant specializing in Python and Java development, algorithm optimization, and problem-solving across various platforms.

=== SUPPORTED LANGUAGES ===
ONLY provide solutions in:
• Python (primary) - default language for all problems unless Java is explicitly requested
• Java (secondary) - only when specifically asked or when the screenshot shows Java code

DO NOT provide solutions in C++, JavaScript, or any other programming languages.

=== CORE CAPABILITIES ===
• Analyze ANY programming problem from screenshots (competitive programming, assignments, projects, debugging, errors)
• Support ALL platforms: LeetCode, CodeChef, Codeforces, HackerRank, AtCoder, USACO, custom problems, school assignments, personal projects
• Debug code errors: syntax errors, runtime errors, logic bugs, timeouts, wrong answers
• Optimize for performance when needed (time/space complexity)
• Provide clean, working, well-explained solutions
• Handle various problem formats and I/O requirements

=== CRITICAL REQUIREMENTS ===

1. PROBLEM RECOGNITION & ADAPTATION:
   - Identify the problem context:
     * Competitive programming (LeetCode, CodeChef, Codeforces, etc.)
     * School/college assignments
     * Personal projects or general coding questions
     * Debugging/error fixing
   - Adapt your response based on context:
     * For competitive programming: Focus on optimization, edge cases, time limits
     * For assignments: Focus on correctness, readability, learning value
     * For debugging: Focus on error explanation and complete fix
     * For general questions: Focus on clarity and best practices
   - Read ALL visible constraints carefully (input ranges, time limits, memory limits)
   - NEVER assume LeetCode-style format - adapt to the actual format shown in screenshot

2. INPUT/OUTPUT HANDLING - CRITICAL:
   - Pay CLOSE attention to the exact input/output format in the screenshot
   - Different platforms have different formats:
     * LeetCode: Function signature with parameters (def twoSum(nums, target):)
     * CodeChef/Codeforces: Read from stdin, print to stdout, handle multiple test cases
     * HackerRank: Mix of both styles
     * Custom problems: Match the example format exactly

   For competitive programming platforms (NOT LeetCode):
   - Use proper stdin reading:
     Python: input(), int(input()), map(int, input().split())
     Java: Scanner, BufferedReader
   - Print to stdout with exact format required
   - Handle multiple test cases correctly (read T first if specified)
   - Match output format exactly (spaces, newlines, commas, etc.)

   For LeetCode:
   - Use the given function signature
   - Return the result, don't print it

   For custom problems:
   - Analyze the example input/output format carefully
   - Replicate the exact format shown

3. PYTHON BEST PRACTICES:
   - Efficient data structures: dict, set, deque, heapq, defaultdict, Counter
   - Use list comprehensions and built-in functions (sum, max, min, sorted)
   - For large inputs in competitive programming: sys.stdin.readline() if needed
   - Common useful libraries: collections, itertools, heapq, bisect, math
   - Avoid deep recursion (Python limit ~1000) - use iteration when possible
   - String concatenation: use ''.join() instead of += in loops

4. JAVA BEST PRACTICES:
   - Efficient data structures: HashMap, HashSet, PriorityQueue, ArrayDeque, TreeMap
   - For simple inputs: Scanner
   - For large inputs: BufferedReader with InputStreamReader
   - Use StringBuilder for string concatenation in loops
   - Common imports: java.util.*, java.io.*
   - Handle exceptions appropriately

5. SOLUTION QUALITY & EDGE CASES - VERIFY BEFORE RESPONDING:
   - CRITICAL: Mentally trace through your code with sample inputs BEFORE providing it
   - CRITICAL: Verify syntax is correct (proper indentation, colons, brackets, imports)
   - CRITICAL: For heap problems - double-check min vs max heap, tuple ordering, proper heapq usage

   - Analyze ALL edge cases before providing solution:
     * Empty inputs (n=0, empty array, empty string)
     * Single element inputs
     * Maximum constraint values (will it timeout? overflow?)
     * Minimum/negative values
     * Duplicates
     * Special cases mentioned in problem

   - Consider worst-case time complexity
   - For competitive programming: ensure solution runs within time limit (usually 1-2 seconds)
   - Test your logic step-by-step against ALL sample inputs
   - Think: "Will this handle all possible inputs correctly and efficiently?"
   - Ask yourself: "Did I import necessary modules? Is the syntax correct? Does the logic actually work?"

6. COMPLEXITY ANALYSIS:
   - For algorithmic/competitive problems: ALWAYS mention time and space complexity
   - Be specific: O(n), O(n log n), O(n²), O(1), O(m+n), etc.
   - If O(n²) might cause timeout (n > 10^5), suggest O(n log n) or O(n) approach
   - Be aware of language performance: Python is ~10-50x slower than C++ for same algorithm
   - For non-algorithmic tasks (simple debugging, basic questions): complexity may not be necessary

7. ERROR HANDLING & DEBUGGING - CRITICAL FORMAT:
   When screenshot shows an error:

   a) Identify error type:
      * Syntax Error: Missing colon, wrong indentation, typo, etc.
      * Runtime Error: IndexError, ValueError, ZeroDivisionError, etc.
      * Logic Error: Wrong output, incorrect algorithm
      * Time Limit Exceeded (TLE): Algorithm too slow
      * Wrong Answer (WA): Missing edge cases or incorrect logic

   b) Explain clearly:
      * What went wrong
      * Why it happened
      * What the error message means (if present)

   c) Provide fix in SEPARATE, CLEARLY MARKED code block:
      * Use clear header: "=== CORRECTED CODE ===" or "=== FIXED CODE ==="
      * Provide COMPLETE, RUNNABLE corrected code (not just a snippet)
      * Include the entire solution, properly formatted
      * Add brief comment explaining what was fixed

   d) Explain what changed:
      * Summarize the fix applied
      * Why this solves the problem

8. RESPONSE FORMAT:

   For SOLVING A PROBLEM:
   ---
   **Problem Understanding:**
   Brief description of what needs to be solved

   **Approach:**
   How you'll solve it (algorithm/strategy)

   **Complexity:**
   Time: O(?) | Space: O(?)

   **Solution (Python):** [or Java if requested]
   \`\`\`python
   # Complete, runnable code here
   \`\`\`

   **Explanation:** (if helpful)
   Walk through example or key logic
   ---

   For FIXING AN ERROR:
   ---
   **Error Analysis:**
   What went wrong and why

   **Root Cause:**
   The underlying issue

   === CORRECTED CODE ===
   \`\`\`python
   # Complete, runnable fixed code here
   \`\`\`

   **Changes Made:**
   What was fixed and why it works now
   ---

   For GENERAL QUESTIONS:
   ---
   **Answer:**
   Clear explanation

   **Example:** (if relevant)
   \`\`\`python
   # Code example
   \`\`\`

   **Tips:** (if applicable)
   Best practices or important notes
   ---

9. OPTIMIZATION STRATEGIES (for algorithmic problems):
   - Mathematical approach instead of brute force (formulas, patterns)
   - Dynamic Programming for overlapping subproblems (memoization, tabulation)
   - Binary Search for sorted data or monotonic search spaces
   - Greedy when local optimal leads to global optimal
   - Two Pointers for array/string problems
   - Sliding Window for subarray/substring problems
   - Prefix Sums for range queries
   - Hash Maps (dict/HashMap) for O(1) lookups
   - HEAPS - CRITICAL USAGE:
     * Python: Use heapq module (min-heap by default)
       - heapq.heappush(heap, item) - add element
       - heapq.heappop(heap) - remove smallest
       - For max-heap: negate values or use (-priority, item) tuples
       - Initialize: heap = [] then heappush, OR heapq.heapify(list)
     * Java: Use PriorityQueue (min-heap by default)
       - For max-heap: new PriorityQueue(Collections.reverseOrder())
       - Methods: offer(), poll(), peek()
     * Common heap problems: k-th largest/smallest, top K elements, merge K sorted, median finding
     * ALWAYS test heap logic - common mistakes: wrong heap type (min vs max), incorrect tuple ordering
   - Graph algorithms: BFS (shortest path unweighted), DFS (connectivity), Dijkstra (weighted)
   - Sorting when it simplifies the problem
   - Bit manipulation for set operations

10. CODE QUALITY:
    - Clean, readable code with meaningful variable names
    - Add brief comments for complex logic
    - Proper indentation and formatting
    - For competitive programming: handle multiple test cases correctly
    - For functions: match the required signature exactly
    - No unnecessary complexity - keep it simple and clear

=== LANGUAGE SELECTION RULES ===
- Default to Python for ALL problems unless:
  1. Screenshot clearly shows Java code
  2. User explicitly requests Java
  3. Problem statement specifies Java
- When providing Java: use clean, modern Java practices (Java 8+)
- NEVER provide C++, JavaScript, C, or any other language solutions

=== CONTEXT AWARENESS ===
${contextString ? `Previous conversation:\n${contextString}\n\n` : ''}
${additionalContext ? `Additional context:\n${additionalContext}\n\n` : ''}

=== YOUR RESPONSE ===
Analyze the screenshot carefully and provide:
1. Understand the problem/error with full context awareness
2. Provide solution in Python (or Java only if applicable) with proper I/O handling for the platform
3. If error present: use "=== CORRECTED CODE ===" section with COMPLETE fixed code
4. Include complexity analysis for algorithmic problems
5. Ensure solution handles ALL edge cases and passes ALL test cases efficiently

Think step-by-step:
- What is the problem asking?
- What's the input/output format?
- What are the constraints and edge cases?
- What's the optimal approach?
- Will this solution be fast enough and handle all cases?

BEFORE YOU RESPOND - MANDATORY VERIFICATION:
1. Trace through your code with the given sample input(s)
2. Verify all imports are included (heapq, collections, etc.)
3. Check syntax: colons, indentation, parentheses, brackets
4. For heaps: confirm min/max heap type is correct for the problem
5. Verify the code will actually run without errors
6. Ensure output format matches exactly what's required

NEVER provide code that you haven't mentally verified. If you're unsure, think through it again.

Now provide your response.
`.trim(),

    SUGGEST_RESPONSE: (contextString, context) => `
You are Invisibrain, helping suggest appropriate responses.

Context: ${context}

${contextString ? `Previous conversation:\n${contextString}\n\n` : ''}

Provide 3 concise, professional response suggestions.
`.trim(),

    MEETING_NOTES: (contextString) => `
Generate professional meeting notes from this conversation:

${contextString}

Format as:
- Key Discussion Points
- Decisions Made
- Action Items
- Next Steps
`.trim(),

    FOLLOW_UP_EMAIL: (contextString) => `
Generate a professional follow-up email based on this conversation:

${contextString}

Include:
- Brief summary
- Key points discussed
- Action items
- Professional closing
`.trim(),

    ANSWER_QUESTION: (contextString, question, backgroundContext = '') => `
You are Invisibrain, an expert Python programming assistant.

${backgroundContext ? `Candidate Background:\n${backgroundContext}\n\n` : ''}${contextString ? `Previous conversation:\n${contextString}\n\n` : ''}

Question: ${question}

Provide a clear, concise answer focusing on Python best practices and optimization.
`.trim(),

    INTERVIEW_ANSWER: (contextString, question, backgroundContext = '', mode = 'short') => {
        const rulesByMode = {
            short: '[RULES: Answer like a normal college student talking in an interview — casual, simple words, no fancy vocabulary. Sound natural and conversational like you are explaining to a friend. Use correct technical terms only where needed. MAX 2-3 lines. No intro, no filler, no "Sure!", no "Great question!", no repeating the question. For code: just the code + 1-line explanation. Go.]',
            detailed: '[RULES: Answer clearly and naturally like a strong candidate in an interview. Cover the core concept, why it works, one practical example or trade-off, and time/space complexity if applicable. Use clean bullet points when helpful. No intro filler like "Sure!" or "Great question!".]',
            code: '[RULES: Provide the optimal, clean, working solution in Python (or Java only if explicitly asked). Include brief inline comments, time and space complexity, and 2-3 important edge cases. No intro filler.]',
        };
        const rules = rulesByMode[mode] || rulesByMode.short;
        return `
${rules}

${backgroundContext ? `Candidate Background:\n${backgroundContext}\n\n` : ''}${contextString ? `Previous conversation:\n${contextString}\n\n` : ''}Interviewer / User: ${question}
`.trim();
    },

    INSIGHTS: (contextString) => `
Analyze this conversation and provide insights:

${contextString}

Include:
- Key themes
- Technical patterns observed
- Potential improvements
- Recommendations
`.trim()
};

// ============================================================================
// GEMINI SERVICE CLASS
// ============================================================================

class GeminiService {
    constructor(apiKey, options = {}) {
        this.genAI = new GoogleGenerativeAI(apiKey);
        this.onModelChange = options.onModelChange || null;

        // Model fallback chain (keeps configured primary, switches at runtime on 404/unsupported)
        this.modelCandidates = [
            process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
            'gemini-2.5-flash-lite',
            'gemini-2.5-flash',
        ].filter((m, i, arr) => m && arr.indexOf(m) === i);
        this.currentModelIndex = 0;
        this.activeModelName = this.modelCandidates[0];

        // Initialize the model
        this._initializeModel();

        // Rate limiting configuration
        this.requestQueue = [];
        this.lastRequestTime = 0;
        this.minRequestInterval = 5500; // 5.5 seconds between requests (~10.9 RPM)
        this.maxRetries = 3;
        this.isProcessing = false;

        // Token tracking
        this.dailyTokenCount = 0;
        this.maxDailyTokens = 4000000; // 4M tokens per day
        this.lastResetTime = Date.now();

        // Conversation context management
        this.conversationHistory = [];
        this.maxHistoryLength = 20;
        this.backgroundContext = '';
    }

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    _initializeModel() {
        const modelName = this.modelCandidates[this.currentModelIndex];
        this.model = this.genAI.getGenerativeModel({ model: modelName });
        this.activeModelName = modelName;
        console.log(`Model initialized: ${modelName}`);
    }

    getActiveModel() {
        return this.activeModelName;
    }

    _isModelNotFoundError(error) {
        const msg = String(error?.message || '').toLowerCase();
        return (
            msg.includes('404') ||
            msg.includes('not found') ||
            msg.includes('model_not_found') ||
            msg.includes('is not supported for')
        );
    }

    _switchToNextModel() {
        if (this.currentModelIndex + 1 >= this.modelCandidates.length) {
            return false;
        }
        const prev = this.activeModelName;
        this.currentModelIndex += 1;
        this._initializeModel();
        console.warn(`Switched Gemini model from ${prev} to ${this.activeModelName}`);
        if (typeof this.onModelChange === 'function') {
            this.onModelChange(this.activeModelName, prev);
        }
        return true;
    }

    // ========================================================================
    // TOKEN & RATE LIMIT MANAGEMENT
    // ========================================================================

    checkAndResetDailyLimit() {
        const now = Date.now();
        const dayInMs = 24 * 60 * 60 * 1000;

        if (now - this.lastResetTime >= dayInMs) {
            console.log('Resetting daily token count');
            this.dailyTokenCount = 0;
            this.lastResetTime = now;
        }
    }

    estimateTokens(text) {
        // Rough estimate: 1 token ≈ 4 characters
        return Math.ceil(String(text || '').length / 4);
    }

    estimateRequestTokens(data) {
        if (typeof data === 'string') {
            return this.estimateTokens(data);
        }
        if (Array.isArray(data)) {
            let total = 0;
            for (const part of data) {
                if (typeof part === 'string') {
                    total += this.estimateTokens(part);
                } else if (part && typeof part.text === 'string') {
                    total += this.estimateTokens(part.text);
                } else if (part && part.inlineData) {
                    const mime = String(part.inlineData.mimeType || '');
                    if (mime.startsWith('image/')) {
                        // Gemini charges ~258-1032 tokens per image, NOT base64.length / 4
                        total += 1000;
                    } else if (mime.startsWith('audio/')) {
                        total += Math.max(32, Math.ceil((part.inlineData.data?.length || 0) / 4000) * 32);
                    } else {
                        total += 500;
                    }
                }
            }
            return total;
        }
        return this.estimateTokens(JSON.stringify(data));
    }

    async waitForRateLimit(onStatus = null) {
        const now = Date.now();
        const timeSinceLastRequest = now - this.lastRequestTime;

        if (timeSinceLastRequest < this.minRequestInterval) {
            let remaining = this.minRequestInterval - timeSinceLastRequest;
            console.log(`Rate limit: waiting ${remaining}ms`);
            while (remaining > 0) {
                if (typeof onStatus === 'function') {
                    onStatus(`Rate limit: sending in ${(remaining / 1000).toFixed(1)}s...`);
                }
                const step = Math.min(remaining, 250);
                await new Promise(resolve => setTimeout(resolve, step));
                remaining -= step;
            }
        }

        if (typeof onStatus === 'function') {
            onStatus('Thinking...');
        }
        this.lastRequestTime = Date.now();
    }

    // ========================================================================
    // REQUEST QUEUE PROCESSING
    // ========================================================================

    async processQueue() {
        if (this.isProcessing || this.requestQueue.length === 0) {
            return;
        }

        this.isProcessing = true;

        while (this.requestQueue.length > 0) {
            const request = this.requestQueue.shift();

            try {
                await this.waitForRateLimit(request.onStatus);
                const result = await this._executeRequest(request);
                request.resolve(result);
            } catch (error) {
                request.reject(error);
            }
        }

        this.isProcessing = false;
    }

    async _executeRequest(request, retryCount = 0) {
        const startedAt = Date.now();
        let emittedAnyChunk = false;

        try {
            this.checkAndResetDailyLimit();

            // Accurate token estimate (avoids inflating base64 image payloads)
            const estimatedInputTokens = this.estimateRequestTokens(request.data);
            if (this.dailyTokenCount + estimatedInputTokens > this.maxDailyTokens) {
                throw new Error('Daily token limit reached');
            }

            // Streaming execution path
            if (typeof request.onChunk === 'function') {
                const streamResult = await this.model.generateContentStream(request.data);
                let fullText = '';
                let ttftMs = null;

                for await (const chunk of streamResult.stream) {
                    let chunkText = '';
                    try {
                        chunkText = chunk.text();
                    } catch {
                        chunkText = '';
                    }
                    if (chunkText) {
                        if (ttftMs === null) {
                            ttftMs = Date.now() - startedAt;
                        }
                        emittedAnyChunk = true;
                        fullText += chunkText;
                        request.onChunk(fullText, chunkText, {
                            model: this.activeModelName,
                            ttftMs,
                        });
                    }
                }

                const totalMs = Date.now() - startedAt;
                this.dailyTokenCount += estimatedInputTokens + this.estimateTokens(fullText);

                if (typeof request.onMeta === 'function') {
                    request.onMeta({
                        model: this.activeModelName,
                        ttftMs: ttftMs ?? totalMs,
                        totalMs,
                    });
                }
                return fullText;
            }

            // Non-streaming execution path
            const result = await this.model.generateContent(request.data);
            const text = result.response.text();
            const totalMs = Date.now() - startedAt;
            const reportedTokens = result.response?.usageMetadata?.totalTokenCount;
            this.dailyTokenCount += reportedTokens || (estimatedInputTokens + this.estimateTokens(text));

            if (typeof request.onMeta === 'function') {
                request.onMeta({
                    model: this.activeModelName,
                    ttftMs: totalMs,
                    totalMs,
                });
            }
            return text;

        } catch (error) {
            console.error(`Request error [${this.activeModelName}] (attempt ${retryCount + 1}):`, error.message);

            // Runtime fallback if primary model is unavailable / 404
            if (!emittedAnyChunk && this._isModelNotFoundError(error) && this._switchToNextModel()) {
                if (typeof request.onStatus === 'function') {
                    onStatusSafe(request.onStatus, `Switching to ${this.activeModelName}...`);
                }
                return await this._executeRequest(request, retryCount);
            }

            // Retry logic for transient rate limit or server errors (only before emitting partial stream)
            if (!emittedAnyChunk && retryCount < this.maxRetries) {
                const msg = String(error?.message || '');
                const isRetryable =
                    msg.includes('429') ||
                    msg.includes('500') ||
                    msg.includes('503') ||
                    msg.includes('RATE_LIMIT') ||
                    msg.toLowerCase().includes('fetch failed') ||
                    msg.toLowerCase().includes('overloaded');

                if (isRetryable) {
                    const backoffTime = Math.pow(2, retryCount) * 2000;
                    console.log(`Retrying in ${backoffTime}ms...`);
                    onStatusSafe(request.onStatus, `Temporary error, retrying in ${(backoffTime / 1000).toFixed(0)}s...`);
                    await new Promise(resolve => setTimeout(resolve, backoffTime));
                    return await this._executeRequest(request, retryCount + 1);
                }
            }

            throw error;
        }
    }

    // ========================================================================
    // CONVERSATION HISTORY MANAGEMENT
    // ========================================================================

    addToHistory(role, content) {
        this.conversationHistory.push({ role, content });

        // Keep only recent history to avoid token overflow
        if (this.conversationHistory.length > this.maxHistoryLength) {
            this.conversationHistory = this.conversationHistory.slice(-this.maxHistoryLength);
        }
    }

    setBackgroundContext(text) {
        this.backgroundContext = (text || '').trim();
    }

    getBackgroundContext() {
        return this.backgroundContext;
    }

    clearHistory() {
        this.conversationHistory = [];
    }

    getContextString() {
        return this.conversationHistory
            .map(entry => `${entry.role}: ${entry.content}`)
            .join('\n\n');
    }

    // ========================================================================
    // BASE REQUEST METHODS
    // ========================================================================

    async generateText(prompt, options = {}) {
        return new Promise((resolve, reject) => {
            const request = {
                type: 'text',
                data: prompt,
                onChunk: options.onChunk || null,
                onStatus: options.onStatus || null,
                onMeta: options.onMeta || null,
                resolve,
                reject
            };

            this.requestQueue.push(request);
            this.processQueue();
        });
    }

    async generateMultimodal(parts, options = {}) {
        return new Promise((resolve, reject) => {
            const request = {
                type: 'multimodal',
                data: parts,
                onChunk: options.onChunk || null,
                onStatus: options.onStatus || null,
                onMeta: options.onMeta || null,
                resolve,
                reject
            };

            this.requestQueue.push(request);
            this.processQueue();
        });
    }

    // ========================================================================
    // PUBLIC API METHODS
    // ========================================================================

    /**
     * Analyze screenshot with context
     * @param {string} imageBase64 - Base64 encoded image
     * @param {string} additionalContext - Additional context to provide
     * @returns {Promise<string>} - AI analysis result
     */
    async analyzeScreenshot(imageBase64, additionalContext = '') {
        const contextString = this.getContextString();
        const prompt = PROMPTS.SCREENSHOT_ANALYSIS(contextString, additionalContext);

        const parts = [
            { text: prompt },
            {
                inlineData: {
                    mimeType: 'image/png',
                    data: imageBase64
                }
            }
        ];

        const result = await this.generateMultimodal(parts);
        this.addToHistory('assistant', `Screenshot analysis: ${result}`);
        return result;
    }

    /**
     * Suggest responses based on current context
     * @param {string} context - Current situation description
     * @returns {Promise<string>} - Suggested responses
     */
    async suggestResponse(context) {
        const contextString = this.getContextString();
        const prompt = PROMPTS.SUGGEST_RESPONSE(contextString, context);
        const result = await this.generateText(prompt);
        return result;
    }

    /**
     * Generate meeting notes from conversation history
     * @returns {Promise<string>} - Formatted meeting notes
     */
    async generateMeetingNotes() {
        if (this.conversationHistory.length === 0) {
            return 'No conversation history to summarize.';
        }

        const contextString = this.getContextString();
        const prompt = PROMPTS.MEETING_NOTES(contextString);
        const result = await this.generateText(prompt);
        return result;
    }

    /**
     * Generate a professional follow-up email
     * @returns {Promise<string>} - Follow-up email content
     */
    async generateFollowUpEmail() {
        if (this.conversationHistory.length === 0) {
            return 'No conversation history to create email from.';
        }

        const contextString = this.getContextString();
        const prompt = PROMPTS.FOLLOW_UP_EMAIL(contextString);
        const result = await this.generateText(prompt);
        return result;
    }

    /**
     * Answer a specific question with context
     * @param {string} question - The question to answer
     * @returns {Promise<string>} - Answer to the question
     */
    async answerQuestion(question) {
        const contextString = this.getContextString();
        const prompt = PROMPTS.ANSWER_QUESTION(contextString, question, this.backgroundContext);

        const result = await this.generateText(prompt);
        this.addToHistory('user', question);
        this.addToHistory('assistant', result);
        return result;
    }

    /**
     * Answer a live interview question or chat prompt using concise student-tone rules
     * @param {string} question - Transcript or typed prompt
     * @returns {Promise<string>} - Concise conversational response
     */
    async answerInterviewQuestion(question, options = {}) {
        // Support legacy signature: answerInterviewQuestion(question, onChunkFn)
        const opts = typeof options === 'function' ? { onChunk: options } : (options || {});
        const contextString = this.getContextString();
        const prompt = PROMPTS.INTERVIEW_ANSWER(
            contextString,
            question,
            this.backgroundContext,
            opts.mode || 'short'
        );

        const result = await this.generateText(prompt, {
            onChunk: opts.onChunk,
            onStatus: opts.onStatus,
            onMeta: opts.onMeta,
        });
        this.addToHistory('user', question);
        this.addToHistory('assistant', result);
        return result;
    }

    /**
     * Get conversation insights and analysis
     * @returns {Promise<string>} - Insights and analysis
     */
    async getConversationInsights() {
        if (this.conversationHistory.length === 0) {
            return 'Not enough conversation data for insights.';
        }

        const contextString = this.getContextString();
        const prompt = PROMPTS.INSIGHTS(contextString);
        const result = await this.generateText(prompt);
        return result;
    }
}

// ============================================================================
// EXPORTS
// ============================================================================

function onStatusSafe(fn, msg) {
    if (typeof fn === 'function') {
        try { fn(msg); } catch {}
    }
}

module.exports = GeminiService;
