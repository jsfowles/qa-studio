import { database } from "./database";

export const getScreenshot = async (round: string, comment: string) => {
  const [row] = await database()<{ content_type: string; image: Buffer }[]>`
    SELECT content_type, image FROM qa_screenshots WHERE round_id=${round} AND comment_id=${comment}`;
  return row;
};
