/**
 * Campfire sound made from noise, so there is no audio file to ship: a low roar plus random crackles.
 * Returns a switch; the audio context is only created on the first call, which must come from a click.
 */
export function createFireSound() {
  let context: AudioContext | undefined;
  return (on: boolean) => {
    if (!context) {
      context = new AudioContext();
      const rate = context.sampleRate, buffer = context.createBuffer(1, rate * 8, rate), data = buffer.getChannelData(0);
      let roar = 0, pop = 0;
      for (let i = 0; i < data.length; i++) {
        const white = Math.random() * 2 - 1;
        roar = (roar + 0.02 * white) / 1.02; // brown noise: the steady burn
        if (Math.random() < 0.00025) pop = Math.random() ** 2; // a crackle, a few milliseconds long
        pop *= 0.994;
        const edge = Math.min(1, i / 2000, (data.length - i) / 2000); // fade the ends so the loop does not click
        data[i] = (roar * 2.2 + white * pop * 0.6) * edge;
      }
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer;
      source.loop = true;
      gain.gain.value = 0.5;
      source.connect(gain).connect(context.destination);
      source.start();
    }
    return on ? context.resume() : context.suspend();
  };
}
