// Shared Storage worklet for the fenced-frame attack: selectURL picks the first URL, which resolves to a FencedFrameConfig.
class Pick { async run() { return 0; } }
register('pick', Pick);
