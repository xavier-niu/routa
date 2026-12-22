// Guess where a node is from its name, so a search for "Japan" finds
// "vless-jp-03". Providers name nodes in many ways: flags, ISO codes,
// English or Chinese place names.

interface Region {
  en: string;
  keys: RegExp;
}

const regions: Region[] = [
  {
    en: "China",
    keys: /🇨🇳|\bcn\b|china|beijing|shanghai|guangzhou|shenzhen|中国|中國|北京|上海|广州|深圳/i,
  },
  {
    en: "Hong Kong",
    keys: /🇭🇰|\bhk\b|\bhkg\b|hong ?kong|香港|港/i,
  },
  {
    en: "Taiwan",
    keys: /🇹🇼|\btw\b|\btpe\b|taiwan|hinet|台湾|台灣|台北/i,
  },
  {
    en: "Japan",
    keys: /🇯🇵|\bjp\b|\bnrt\b|\bhnd\b|\bkix\b|japan|tokyo|osaka|日本|东京|東京|大阪/i,
  },
  {
    en: "Singapore",
    keys: /🇸🇬|\bsg\b|singapore|新加坡|狮城/i,
  },
  {
    en: "Korea",
    keys: /🇰🇷|\bkr\b|korea|seoul|韩国|首尔/i,
  },
  {
    en: "United States",
    keys: /🇺🇸|\bus\b|\busa\b|united states|america|los angeles|\bla\b|\blax\b|\bsjc\b|\bsea\b|\bnyc\b|san jose|seattle|new york|dallas|chicago|美国|洛杉矶|硅谷|西雅图|圣何塞/i,
  },
  {
    en: "United Kingdom",
    keys: /🇬🇧|\buk\b|united kingdom|britain|london|英国|伦敦/i,
  },
  {
    en: "Germany",
    keys: /🇩🇪|\bde\b|germany|frankfurt|berlin|德国|法兰克福/i,
  },
  {
    en: "France",
    keys: /🇫🇷|\bfr\b|france|paris|法国|巴黎/i,
  },
  {
    en: "Netherlands",
    keys: /🇳🇱|\bnl\b|netherlands|amsterdam|荷兰/i,
  },
  {
    en: "Canada",
    keys: /🇨🇦|\bca\b|canada|toronto|vancouver|加拿大/i,
  },
  {
    en: "Australia",
    keys: /🇦🇺|\bau\b|australia|sydney|澳大利亚|澳洲|悉尼/i,
  },
  {
    en: "India",
    keys: /🇮🇳|\bin\b|india|mumbai|印度/i,
  },
  {
    en: "Turkey",
    keys: /🇹🇷|\btr\b|turkey|istanbul|土耳其/i,
  },
  {
    en: "Russia",
    keys: /🇷🇺|\bru\b|russia|moscow|俄罗斯/i,
  },
];

export const placeOf = (name: string) =>
  regions.find((r) => r.keys.test(name.replace(/[-_|·]/g, " ")))?.en;

export type Quality = "great" | "ok" | "slow" | "down" | "unknown";

export function qualityOf(ms?: number, error?: string): Quality {
  if (error) return "down";
  if (ms === undefined) return "unknown";
  if (ms < 200) return "great";
  if (ms < 500) return "ok";
  return "slow";
}
