export const defaultBoardColor = "#22d9ff";

export const boardColors = [
  ["Red", "#ef3339"], ["Orange", "#ff8c32"], ["Yellow", "#ffe923"],
  ["Green", "#24c065"], ["Cyan", defaultBoardColor], ["Blue", "#515df0"],
  ["Purple", "#ab55c7"], ["White", "#ffffff"], ["Black", "#000000"],
] as const;

export type BoardColor = typeof boardColors[number][1];
