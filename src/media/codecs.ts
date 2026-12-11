import type { types } from "mediasoup";


export const mediaCodecs: types.RouterRtpCodecCapability[] = [
    { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2 }

]