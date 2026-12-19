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

export function profileConfig({ service, profileId, maxTokens, timeout }) {
    if (typeof service?.sendRequest !== 'function' || typeof profileId !== 'string' || !profileId.trim()
        || !Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > 128000
        || !Number.isFinite(timeout) || timeout <= 0 || timeout > 600)
        throw Error('Check summary profile, output tokens and timeout');
    return { service, profileId: profileId.trim(), maxTokens, timeout };
}

export async function requestProfile(config, messages, signal) {
    const { service, profileId, maxTokens, timeout } = profileConfig(config);
    if (!Array.isArray(messages) || !messages.length || messages.some(message =>
        !['system', 'user'].includes(message.role) || typeof message.content !== 'string'))
        throw Error('Invalid summary request');
    const start = performance.now(), controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, timeout * 1000);
    try {
        signal?.throwIfAborted();
        const result = await service.sendRequest(profileId, messages, maxTokens, {
            stream: false, signal: controller.signal, extractData: true,
            includePreset: true, includeInstruct: true,
        });
        controller.signal.throwIfAborted();
        const text = typeof result === 'string' ? result : result?.content ?? result?.text;
        if (typeof text !== 'string' || !text.trim()) throw Error('Empty summary response');
        const raw = result?.usage, input = raw?.input_tokens ?? raw?.prompt_tokens;
        const output = raw?.output_tokens ?? raw?.completion_tokens;
        const usage = [input, output].every(n => Number.isSafeInteger(n) && n >= 0) ? [input, output] : null;
        return { text, usage, ms: Math.round(performance.now() - start) };
    } catch (error) {
        if (signal?.aborted) {
            const cancelled = Error('Summary request cancelled');
            cancelled.name = 'AbortError';
            throw cancelled;
        }
        if (controller.signal.aborted) throw Error('Summary request timed out');
        throw Error('Summary connection or response failure');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
    }
}
