// Job sources, normalising and filtering. No Claude calls here.
const UA = { 'User-Agent': 'Mozilla/5.0 personal-job-finder' };

async function getJSON(url, headers = {}) {
  const res = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

export function stripHtml(html = '') {
  return String(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
}

const job = (o) => ({ ...o, description: stripHtml(o.description), date: o.date ? new Date(o.date).toISOString() : null });

// Each source takes the search keywords (and country) and returns normalised jobs.
// All are free public APIs; their terms ask that you link back to the original posting, which the UI does.
export const sources = {
  async himalayas(keywords) {
    const lists = await Promise.all(keywords.map((k) => getJSON(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(k)}`)));
    return lists.flatMap((d) => d.jobs.map((j) => job({
      source: 'Himalayas', title: j.title, company: j.companyName, url: j.applicationLink || j.guid,
      location: (j.locationRestrictions || []).join(', '), remote: true,
      date: j.pubDate * 1000, description: j.description || j.excerpt,
      salary: j.minSalary ? `${j.minSalary}-${j.maxSalary} ${j.currency}` : '',
    })));
  },
  async remotive(keywords) {
    const lists = await Promise.all(keywords.map((k) => getJSON(`https://remotive.com/api/remote-jobs?category=software-dev&search=${encodeURIComponent(k)}`)));
    return lists.flatMap((d) => d.jobs.map((j) => job({
      source: 'Remotive', title: j.title, company: j.company_name, url: j.url,
      location: j.candidate_required_location, remote: true, date: j.publication_date,
      description: j.description, salary: j.salary,
    })));
  },
  async remoteok() {
    const d = await getJSON('https://remoteok.com/api');
    return d.slice(1).map((j) => job({
      source: 'Remote OK', title: j.position, company: j.company, url: j.url,
      location: j.location, remote: true, date: j.date, description: j.description,
      salary: j.salary_max ? `${j.salary_min}-${j.salary_max} USD` : '',
    }));
  },
  async jobicy() {
    const d = await getJSON('https://jobicy.com/api/v2/remote-jobs?count=100&industry=dev');
    return d.jobs.map((j) => job({
      source: 'Jobicy', title: j.jobTitle, company: j.companyName, url: j.url,
      location: j.jobGeo, remote: true, date: j.pubDate, description: j.jobDescription || j.jobExcerpt, salary: '',
    }));
  },
  async arbeitnow() {
    const d = await getJSON('https://www.arbeitnow.com/api/job-board-api');
    return d.data.map((j) => job({
      source: 'Arbeitnow', title: j.title, company: j.company_name, url: j.url,
      location: j.location, remote: j.remote, date: j.created_at * 1000, description: j.description, salary: '',
    }));
  },
  // LinkedIn, Indeed, Glassdoor etc. via Google for Jobs. Only runs when JSEARCH_KEY is set (free tier on RapidAPI).
  async jsearch(keywords, country) {
    if (!process.env.JSEARCH_KEY) return [];
    const headers = { 'X-RapidAPI-Key': process.env.JSEARCH_KEY, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' };
    const queries = keywords.flatMap((k) => [`${k} remote`, ...(country ? [`${k} in ${country}`] : [])]);
    const lists = await Promise.all(queries.map((q) =>
      getJSON(`https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(q)}&date_posted=month&num_pages=1`, headers)));
    return lists.flatMap((d) => (d.data || []).map((j) => job({
      source: `${j.job_publisher || 'JSearch'}`, title: j.job_title, company: j.employer_name, url: j.job_apply_link,
      location: [j.job_city, j.job_country].filter(Boolean).join(', '), remote: !!j.job_is_remote,
      date: j.job_posted_at_datetime_utc, description: j.job_description,
      salary: j.job_max_salary ? `${j.job_min_salary}-${j.job_max_salary} ${j.job_salary_currency || ''}` : '',
    })));
  },
};

// Runs every source; one failing site never kills the search.
export async function fetchAll(keywords, country) {
  const names = Object.keys(sources);
  const settled = await Promise.allSettled(names.map((n) => sources[n](keywords, country)));
  const errors = [];
  const jobs = settled.flatMap((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    errors.push(`${names[i]}: ${r.reason.message}`);
    return [];
  });
  return { jobs, errors };
}

// shortcut: plain substring match, so "USA" won't match "United States"; type the country the way job boards write it.
export function locationOk(j, country) {
  if (!country) return true;
  const loc = (j.location || '').toLowerCase();
  if (loc.includes(country.toLowerCase())) return true;
  return j.remote && (!loc || /worldwide|anywhere|global|remote/.test(loc));
}

export function dedupe(jobs) {
  const seen = new Set();
  return jobs.filter((j) => {
    const key = `${j.title}|${j.company}`.toLowerCase();
    if (!j.url || !j.title || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Free keyword score used to pick which jobs are worth paying Claude to read.
export function keywordScore(j, profile) {
  const title = j.title.toLowerCase();
  const text = `${title} ${j.description.toLowerCase()}`;
  const titleHits = profile.target_titles.flatMap((t) => t.toLowerCase().split(/\s+/)).filter((w) => w.length > 2 && title.includes(w)).length;
  const skillHits = profile.skills.filter((s) => text.includes(s.toLowerCase())).length;
  return titleHits * 3 + skillHits;
}

export function shortlist(jobs, profile, { country, maxAgeDays = 30, limit = 40, now = Date.now() } = {}) {
  return dedupe(jobs)
    .filter((j) => !j.date || now - new Date(j.date) < maxAgeDays * 864e5)
    .filter((j) => locationOk(j, country))
    .map((j) => ({ ...j, kw: keywordScore(j, profile) }))
    .filter((j) => j.kw > 0)
    .sort((a, b) => b.kw - a.kw)
    .slice(0, limit);
}

// Pulls a GitHub user's public repos and a portfolio page's text so Claude can read them with the resume.
export async function readLinks(github, portfolio) {
  const parts = [];
  const user = github?.match(/github\.com\/([^/?#]+)/)?.[1] || (github && !github.includes('/') ? github : null);
  if (user) {
    try {
      const repos = await getJSON(`https://api.github.com/users/${user}/repos?sort=updated&per_page=30`);
      parts.push(`GitHub (${user}) repos:\n` + repos.filter((r) => !r.fork)
        .map((r) => `- ${r.name} [${r.language || '?'}] ${r.description || ''}`).join('\n'));
    } catch (e) { parts.push(`GitHub: could not read (${e.message})`); }
  }
  if (portfolio) {
    try {
      const res = await fetch(portfolio, { headers: UA, signal: AbortSignal.timeout(20000) });
      parts.push(`Portfolio (${portfolio}):\n` + stripHtml((await res.text()).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')).slice(0, 6000));
    } catch (e) { parts.push(`Portfolio: could not read (${e.message})`); }
  }
  return parts.join('\n\n');
}
