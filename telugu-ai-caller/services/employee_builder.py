"""
AI Employee Builder & Creation Assistant.
Generates an AI employee draft from a plain-language instruction, for the signed-in company and from its own
business profile (step 4, 2 Dec 2026: every draft used to be written for S P Associates' software sales, and
the fallback drafts were about websites and clinic software whatever the business was).
"""

import json
import re
from typing import Any, Dict, Optional

from loguru import logger

from services.sarvam_service import sarvam_client
from database import get_company_profile

LANGS = {"telugu": "te-IN", "hindi": "hi-IN", "tamil": "ta-IN", "kannada": "kn-IN", "malayalam": "ml-IN", "english": "en-IN"}

FALLBACK_GREETING = {
    "te-IN": "నమస్కారం అండి! నేను {company} నుండి {agent} మాట్లాడుతున్నాను. ఒక్క నిమిషం మాట్లాడవచ్చా అండి?",
    "hi-IN": "नमस्ते! मैं {company} से {agent} बात कर रही हूँ। क्या आपसे एक मिनट बात कर सकती हूँ?",
    "en-IN": "Hello! This is {agent} from {company}. Is this a good time to talk for a minute?",
    "ta-IN": "வணக்கம்! நான் {company}-லிருந்து {agent} பேசுகிறேன். ஒரு நிமிடம் பேசலாமா?",
    "kn-IN": "ನಮಸ್ಕಾರ! ನಾನು {company} ಇಂದ {agent} ಮಾತನಾಡುತ್ತಿದ್ದೇನೆ. ಒಂದು ನಿಮಿಷ ಮಾತನಾಡಬಹುದೇ?",
    "ml-IN": "നമസ്കാരം! ഞാൻ {company}-ൽ നിന്ന് {agent} ആണ് സംസാരിക്കുന്നത്. ഒരു മിനിറ്റ് സംസാരിക്കാമോ?",
}


def pick_language(instruction: str, preferred: Optional[str]) -> str:
    if preferred in FALLBACK_GREETING:
        return preferred
    lower = (instruction or "").lower()
    for word, code in LANGS.items():
        if word in lower:
            return code
    return "te-IN"


def voice_for(language: str) -> str:
    """The voice the call engine really uses for this language (other names were ignored on calls)."""
    from voice_agent.language import VOICES
    return VOICES.get(language, VOICES["en-IN"])


class EmployeeBuilder:
    async def generate_draft_from_instruction(self, instruction: str, preferred_language: Optional[str] = None,
                                              account_id: Optional[int] = None) -> Dict[str, Any]:
        """A draft AI employee (status 'draft') for this company, from its business profile."""
        from services import business_profile
        profile = get_company_profile(**({"account_id": account_id} if account_id else {}))
        company_name = profile.get("agency_name") or "our company"
        facts = "" if business_profile.is_platform(account_id) else business_profile.facts_for_ai(account_id)[:3000]
        goal = business_profile.call_goal(account_id)
        lang = pick_language(instruction, preferred_language)
        speaker = voice_for(lang)

        llm_prompt = f"""
You are an expert designer of AI phone agents. Design one AI phone employee for {company_name}.
What the business owner wants:
"{instruction}"
{('What the company told us about itself (use only these facts; never invent services or prices):' + facts) if facts else ''}
{('The next step the company wants agreed on calls: ' + goal) if goal else ''}

Return ONLY valid JSON with exactly these keys:
{{
  "name": "A short Indian first name for a woman, then the role (e.g. Ananya - Admissions Counsellor)",
  "role": "Job title",
  "description": "One or two sentences on what this employee does on calls",
  "language": "{lang}",
  "greeting": "One short, warm opening line in the language {lang}, saying her name and {company_name}, ending with one easy question",
  "calling_objective": "The main goal of each call",
  "system_prompt": "Clear instructions for how she should talk and what she should do on calls for this business",
  "sales_script": "The conversation steps, in order",
  "qualification_questions": "Three questions to understand the customer's need",
  "status": "draft"
}}
"""
        try:
            raw = await sarvam_client.chat_completion(messages=[
                {"role": "system", "content": "You design AI phone agents. Return ONLY pure raw JSON."},
                {"role": "user", "content": llm_prompt}], temperature=0.3, max_tokens=700)
            match = re.search(r"\{.*\}", raw or "", re.DOTALL)
            if match:
                parsed = json.loads(match.group(0))
                parsed.update({"language": lang, "voice_speaker": speaker, "status": "draft", "is_active": False,
                               "working_hours": "09:00 - 19:00", "max_call_duration_seconds": 600})
                return parsed
        except Exception as e:
            logger.warning(f"AI draft generation failed, using the simple template: {e}")

        agent = "Priya"
        objective = goal or "Understand what the customer needs and agree a clear next step (a callback, a visit or details on WhatsApp)."
        return {
            "name": f"{agent} - Customer Executive",
            "role": "Customer Executive",
            "description": f"Calls customers for {company_name}, understands their need and agrees the next step.",
            "language": lang,
            "voice_speaker": speaker,
            "greeting": FALLBACK_GREETING[lang].format(agent=agent, company=company_name),
            "calling_objective": objective,
            "system_prompt": (f"You are {agent}, calling for {company_name}. {instruction.strip()} "
                              "Answer only from the company information; if you don't know, say the team will confirm."),
            "sales_script": "1. Greet and check it is a good time -> 2. Understand the need -> 3. Answer from the company "
                            "information -> 4. Handle concerns -> 5. Agree the next step",
            "qualification_questions": "1. What are you looking for?\n2. When do you need it?\n3. What is the best time for our team to call you?",
            "working_hours": "09:00 - 19:00",
            "max_call_duration_seconds": 600,
            "status": "draft",
            "is_active": False,
        }


employee_builder = EmployeeBuilder()
