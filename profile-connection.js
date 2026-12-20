const responseErrors = new WeakSet();
const responseError = message => {
    const error = Error(message);
    responseErrors.add(error);
    return error;
};

function responseDetails(result) {
    const choice = Array.isArray(result?.choices) ? result.choices[0]
        : Array.isArray(result?.results) ? result.results[0] : null;
    const message = choice?.message;
    const text = typeof result === 'string' ? result
        : message?.content ?? choice?.text ?? result?.content ?? result?.text;
    const raw = result?.usage, input = raw?.input_tokens ?? raw?.prompt_tokens;
    const output = raw?.output_tokens ?? raw?.completion_tokens;
    const usage = [input, output].every(n => Number.isSafeInteger(n) && n >= 0) ? [input, output] : null;
    return { text, usage, finishReason: choice?.finish_reason ?? choice?.native_finish_reason ?? result?.finish_reason,
        reasoning: message?.reasoning ?? message?.reasoning_content ?? choice?.reasoning ?? result?.reasoning };
}

export function supportedProfiles(c, service) {
    if (c.extensionSettings.disabledExtensions?.includes('connection-manager'))
        throw Error('Connection Manager is unavailable');
    if (typeof service?.getSupportedProfiles !== 'function')
        throw Error('Connection Profile service unavailable');
    const profiles = service.getSupportedProfiles().map(profile => ({
        id: profile.id, name: profile.name, api: profile.api, mode: profile.mode,
    }));
    if (profiles.some(profile => !profile.id || !profile.name)
        || new Set(profiles.map(profile => profile.id)).size !== profiles.length)
        throw Error('Ambiguous connection profiles');
    return profiles;
}

export function profileConfig({ service, profileId, maxTokens, timeout, extractData = true }) {
    if (typeof service?.sendRequest !== 'function' || typeof profileId !== 'string' || !profileId.trim()
        || !Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > 128000
        || !Number.isFinite(timeout) || timeout <= 0 || timeout > 600 || typeof extractData !== 'boolean')
        throw Error('Check summary profile, output tokens and timeout');
    return { service, profileId: profileId.trim(), maxTokens, timeout, extractData };
}

export function summaryTestTokens(maxTokens) {
    const value = Number(maxTokens);
    if (!Number.isSafeInteger(value) || value <= 0 || value > 128000)
        throw Error('Check summary profile, output tokens and timeout');
    return Math.min(512, value);
}

export async function requestProfile(config, messages, signal, onSnapshot = null) {
    const { service, profileId, maxTokens, timeout, extractData } = profileConfig(config);
    if (!Array.isArray(messages) || !messages.length || messages.some(message =>
        !['system', 'user'].includes(message.role) || typeof message.content !== 'string'))
        throw Error('Invalid summary request');
    const start = performance.now(), controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, timeout * 1000);
    try {
        signal?.throwIfAborted();
        let result = await service.sendRequest(profileId, messages, maxTokens, {
            stream: typeof onSnapshot === 'function', signal: controller.signal, extractData,
            includePreset: true, includeInstruct: true,
        });
        controller.signal.throwIfAborted();
        // Connection Manager yields cumulative snapshots, not token deltas.
        if (typeof result === 'function' && onSnapshot) {
            const stream = result();
            result = null;
            for await (const chunk of stream) {
                controller.signal.throwIfAborted();
                if (typeof chunk?.text !== 'string') throw responseError('Invalid summary stream');
                const reasoning = typeof chunk.state?.reasoning === 'string' ? chunk.state.reasoning : '';
                result = { text: chunk.text, reasoning, usage: chunk.usage, finish_reason: chunk.finish_reason };
                onSnapshot({ reasoning, characters: chunk.text.length });
            }
            controller.signal.throwIfAborted();
        }
        const response = responseDetails(result);
        if (response.finishReason === 'length') {
            const error = responseError('Summary response reached the token limit. Increase the output limit before retrying.');
            if (typeof response.text === 'string' && response.text.trim())
                Object.defineProperty(error, 'partialDraft', { value: response.text });
            throw error;
        }
        if (typeof response.text !== 'string' || !response.text.trim()) {
            if (typeof response.reasoning === 'string' && response.reasoning.trim())
                throw responseError('Summary response contained reasoning but no content; increase Summary max output tokens');
            throw responseError('Empty summary response');
        }
        return { text: response.text, usage: response.usage, ms: Math.round(performance.now() - start),
            ...(typeof response.reasoning === 'string' && response.reasoning.trim()
                ? { reasoning: response.reasoning } : {}) };
    } catch (error) {
        if (signal?.aborted) {
            const cancelled = Error('Summary request cancelled');
            cancelled.name = 'AbortError';
            throw cancelled;
        }
        if (controller.signal.aborted) throw Error('Summary request timed out');
        if (responseErrors.has(error)) throw error;
        throw Error('Summary connection or response failure');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
    }
}
