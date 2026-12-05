interface Rule {
  loader: string,
  match: {
    content_type?: RegExp,
    sources?: RegExp[],
    referers?: RegExp[]
  },
  comment?: string
}

export const rules: Rule[] = [
  {
    loader: "ENC1_SOURCE",
    match: {
      sources: [/abysscdn\.com\/\?v=/]
    },
    comment: "Rule for encryption type 1 from url"
  },
  {
    loader: "ENC1_REF",
    match: {
      referers: [/abysscdn\.com\/\?v=/]
    },
    comment: "Rule for encryption type 1 from referer"
  },
  {
    loader: "VIDEO_M3U8_REMOTE",
    match: {
      content_type: /mpegurl/,
    },
    comment: "Rule for detecting m3u8 from content type"
  },
  {
    loader: "VIDEO_M3U8_REMOTE",
    match: {
      sources: [/^[^?#]*\.m3u8(\?|#|$)/]
    },
    comment: "Rule for detecting m3u8 from url"
  },
  {
    loader: "VIDEO_DASH_XML",
    match: {
      content_type: /dash\+xml/
    },
    comment: "Rule for detecting dash+xml from content type"
  },
  {
    loader: "VIDEO_DASH_XML",
    match: {
      content_type: /xml|octet-stream|text\/plain/,
      sources: [/^[^?#]*\.mpd(\?|#|$)/]
    },
    comment: "Rule for detecting a DASH manifest from url (servers often send .mpd as generic XML)"
  },
  {
    loader: "VIDEO_FILE",
    match: {
      content_type: /^video\/(?!mp2t)/,
      sources: [/^(?!.*\.(m4s|cmf[va])(\?|$))/]
    },
    comment: "Rule for detecting video file excluding mp2t, ts, m4s, m4a, cmfv, cmfa"
  },
  {
    loader: "AUDIO_FILE",
    match: {
      content_type: /^audio\/(?!mp2t)/,
      sources: [/^(?!.*\.(m4s|cmf[va])(\?|$))/]
    },
    comment: "Rule for detecting audio file excluding mp2t, ts, m4s, m4a, cmfv, cmfa"
  },
  {
    loader: "VIDEO_DASH_JSON",
    match: {
      content_type: /[+/]json$/,
      sources: [
        /vimeocdn\.com.*playlist\.json(\?|$)/
      ]
    },
    comment: "Rule for detecting dash+json from url"
  },
  {
    loader: "SUB_VTT",
    match: {
      content_type: /vtt/
    },
    comment: "Rule for detecting vtt subtitles"
  },
  {
    loader: "SUB_SUBS",
    match: {
      content_type: /subrip/
    },
    comment: "Rule for detecting srt subtitles from content type"
  },
  {
    loader: "SUB_SRT",
    match: {
      content_type: /plain/,
      sources: [/\.srt(\?|$)/]
    },
    comment: "Rule for detecting srt subtitles from url"
  },
  {
    loader: "SUB_TTML",
    match: {
      content_type: /ttml/
    },
    comment: "Rule for detecting ttml subtitles"
  }
];