import type { Metadata } from "next";
import { F1CareerHub } from "@/components/f1-career/F1CareerHub";

export const metadata: Metadata = {
  title: "F1 Career Overhaul | LibreCorsa",
  description:
    "Modo Carreira F1 orientado a filosofia de equipe, fornecedores de PU, P&D classico e caotico hibrido com correlacao de tunel de vento e rollback.",
};

export default function F1CareerPage() {
  return <F1CareerHub />;
}
