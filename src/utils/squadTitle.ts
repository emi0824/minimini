export const SQUAD_TITLE_MAX_LENGTH = 20;

const getCharacterLength = (character: string) => (/^[\x00-\x7F]$/.test(character) ? 1 : 2);

export const getSquadTitleLength = (value: string) => (
  Array.from(value).reduce((length, character) => length + getCharacterLength(character), 0)
);

export const truncateSquadTitle = (value: string) => {
  let result = '';
  let length = 0;
  for (const character of Array.from(value)) {
    const characterLength = getCharacterLength(character);
    if (length + characterLength > SQUAD_TITLE_MAX_LENGTH) break;
    result += character;
    length += characterLength;
  }
  return result;
};
