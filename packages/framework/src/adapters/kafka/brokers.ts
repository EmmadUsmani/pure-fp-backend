/** `host1:9092,host2:9092` (the `KAFKA_BROKERS` format) as a list; blank entries are dropped. */
export const parseBrokers = (text: string): readonly string[] =>
  text
    .split(",")
    .map((broker) => broker.trim())
    .filter((broker) => broker !== "")
