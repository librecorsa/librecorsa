import type { CarSkin } from "./car-registry";

/**
 * The Diablo SE30 Jota's nine liveries, from A3DR's mod's own skins [scripts/cars/port_ac_car.py --skins-out skins.json]:
 * each a paint and its cabin's trim, named as the mod names them, the GLB's own purple first, which changes nothing
 */
export const DIABLO_SE30_JOTA_SKINS: readonly CarSkin[] = [
  {
    id: "01_purple_blue",
    name: "Purple/Blue Alcantara",
    swatch: ["#281828", "#281828"],
    files: [],
  },
  {
    id: "grigio_oscuro",
    name: "Silver/Black Alcantara",
    swatch: ["#585858", "#181818"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg", "int_fabric.jpg", "se30_seatbelt.jpg"],
  },
  {
    id: "black_green",
    name: "Black/Beige",
    swatch: ["#101010", "#101010"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg", "stitches_se30.png"],
  },
  {
    id: "dark_green_metallic",
    name: "Dark Green Metallic",
    swatch: ["#081818", "#081818"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg", "int_leatherstripe.jpg", "se30_seatbelt.jpg"],
  },
  {
    id: "lightblue",
    name: "Light Blue",
    swatch: ["#3858b8", "#080818"],
    files: ["ext_paint.jpg", "int_alcantara2.jpg", "int_leatherstripe.jpg"],
  },
  {
    id: "pearl_white",
    name: "White/Black Alcantara",
    swatch: ["#c8d8d8", "#98a8a8"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg", "int_leatherstripe.jpg", "se30_rims_chrome.jpg", "se30_rims_f.jpg", "se30_seatbelt.jpg"],
  },
  {
    id: "red",
    name: "Red",
    swatch: ["#980808", "#180808"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg"],
  },
  {
    id: "titanium",
    name: "Titanium",
    swatch: ["#a8a8a8", "#181818"],
    files: ["ext_paint.jpg", "int_leatherstripe.jpg"],
  },
  {
    id: "yellow",
    name: "Yellow/Black Alcantara",
    swatch: ["#d89808", "#986808"],
    files: ["ext_paint.jpg", "int_alcantara.jpg", "int_alcantara2.jpg", "int_leatherstripe.jpg", "se30_seatbelt.jpg", "stitches_se30.png"],
  },
];
