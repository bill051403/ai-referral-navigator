export type ApolloCandidate = {
  name: string;
  title: string;
  company: string;
  linkedinUrl: string;
  school: string;
  location: string;
  seniority: string;
};

const APOLLO_API_URL = "https://api.apollo.io/api/v1/mixed_people/api_search";

export async function searchPeople(params: {
  company: string;
  titleKeywords?: string[];
  school?: string;
  maxResults?: number;
}): Promise<ApolloCandidate[]> {
  const apiKey = process.env.APOLLO_API_KEY;
  if (!apiKey) {
    throw new Error("APOLLO_API_KEY not configured");
  }

  const body: Record<string, unknown> = {
    organization_name: params.company,
    per_page: Math.min(params.maxResults || 25, 100),
  };

  if (params.titleKeywords && params.titleKeywords.length > 0) {
    body.person_titles = params.titleKeywords;
  }

  const res = await fetch(APOLLO_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      "x-api-key": apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Apollo API error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const people: unknown[] = data.people || [];

  return people
    .map((p: unknown) => {
      const person = p as Record<string, unknown>;
      const org = (person.organization as Record<string, unknown>) || {};
      const linkedinUrl = (person.linkedin_url as string) || "";

      // Skip people without LinkedIn URLs
      if (!linkedinUrl) return null;

      const firstName = (person.first_name as string) || "";
      const lastName = (person.last_name as string) || "";

      return {
        name: `${firstName} ${lastName}`.trim(),
        title: (person.title as string) || "",
        company: (org.name as string) || params.company,
        linkedinUrl,
        school: "", // Apollo people search doesn't return education
        location: [person.city, person.state, person.country]
          .filter(Boolean)
          .join(", "),
        seniority: (person.seniority as string) || "",
      };
    })
    .filter((c): c is ApolloCandidate => c !== null);
}
